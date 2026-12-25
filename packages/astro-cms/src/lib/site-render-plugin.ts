import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type DevEnvironment, type EnvironmentModuleNode, isCSSRequest, normalizePath, type Plugin } from 'vite';
import { generateSiteRenderModule } from './virtual-module-generators.js';

export const VIRTUAL_SITE_RENDER = 'virtual:conloca-site-render';
const RESOLVED_SITE_RENDER = `\0${VIRTUAL_SITE_RENDER}`;

const TYPE_IMPORT =
  /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*\s+as\s+[\w$]+|(?!from\b)[\w$]+)\s*from\s*(['"])[^'"\n]+\1/g;

/** What a script imports, as it writes it, but for `import type`. Read as text: also from code that does not parse. */
export function importsIn(code: string): string[] {
  return [...code.replace(TYPE_IMPORT, '').matchAll(/\b(?:from|import)\s*\(?\s*(['"])([^'"\n]+)\1/g)].map(
    ([, , source = '']) => source,
  );
}

async function importsOf(file: string, environment: DevEnvironment): Promise<string[]> {
  if (!/\.[cm]?[jt]sx?$/.test(file)) return [];
  const code = await readFile(file, 'utf8').catch(() => '');
  if (!/tsx?$/.test(file)) return importsIn(code);
  try {
    // TypeScript also drops an import the code uses only for types, or not at all, unless the site's tsconfig keeps it.
    // Not a static import: Vite 7 lacks this name, which would keep the whole site from starting. It gets the text.
    const { transformWithOxc } = await import('vite');
    const config = environment.getTopLevelConfig();
    return importsIn((await transformWithOxc(code, file, { jsx: 'preserve' }, undefined, config)).code);
  } catch {
    return importsIn(code);
  }
}

/** Whether `source`, as `file` imports it, is an installed package or a file in one. */
function isInstalled(source: string, file: string): boolean {
  const name = /^(?:@[^/]+\/)?\w[^/]*/.exec(source)?.[0];
  if (name === undefined) return false;
  return (createRequire(file).resolve.paths(name) ?? []).some((folder) => existsSync(join(folder, name)));
}

/** Names what `source` stands for in `file`: a relative path means another file in another folder. */
function importKey(source: string, file: string): string {
  return source.startsWith('.') ? join(dirname(file), source) : source;
}

/** What `error` says about `file`, on one line. Vite draws the code under it, for a terminal. */
function reasonOf(error: unknown, file: string, root: string): string {
  const message = stripVTControlCharacters(error instanceof Error ? error.message : String(error));
  const [reason = message] = message.replace(/^Transform failed with \d+ errors?:\s*/, '').split('\n');
  const place = /╭─\[ (\S+) \]/.exec(message)?.[1] ?? normalizePath(relative(root, file));
  return reason.includes(place) ? reason : `${place}: ${reason}`;
}

/**
 * Whether a change of `module` reaches one that `isEnd`, on the way Vite takes to who handles the change. That way may
 * end at one that handles the change itself, as each React component does.
 */
function leadsTo(
  module: EnvironmentModuleNode,
  isEnd: (module: EnvironmentModuleNode) => boolean,
  seen = new Set<EnvironmentModuleNode>(),
): boolean {
  if (seen.has(module)) return false;
  seen.add(module);
  if (isEnd(module)) return true;
  if (module.isSelfAccepting) return false;
  return [...module.importers].some(
    (importer) => !importer.acceptedHmrDeps.has(module) && leadsTo(importer, isEnd, seen),
  );
}

/**
 * Serves the dev editor's virtual:conloca-site-render module: the site's fragment components and editor frames.
 *
 * A file of theirs that does not compile must not reach the browser. Astro would cover the whole editor with an error
 * page nobody can close, and Vite would load the editor again once the file is right, with what was typed in it lost.
 * So the files are compiled here first. When one fails, an editor that opens gets a module that throws the reason, and
 * an open one keeps the components it has until the file is right again. An open editor keeps them too when a file
 * starts to use a library: Vite bundles it anew with those of the editor, and may load the editor again for that.
 *
 * @param fragmentComponentsPath - Absolute path of the render module, or undefined when the site names none
 * @param editorFrames - Route name → absolute path of that route's frame module
 */
export function siteRenderPlugin(
  fragmentComponentsPath: string | undefined,
  editorFrames: Record<string, string>,
): Plugin {
  const entries = [
    ...(fragmentComponentsPath === undefined ? [] : [fragmentComponentsPath]),
    ...Object.values(editorFrames),
  ].map((path) => normalizePath(path));
  /** The site's files behind the module, as far as they were followed, and what those that compiled import. */
  const files = new Set(entries);
  /** Those files and what was never followed: the stylesheets they load, and data files a plugin watches for them. */
  const used = new Set(entries);
  const known = new Set<string>();

  /** Compiles those files, as the browser would ask for them; answers why one does not compile. */
  async function compile(environment: DevEnvironment): Promise<string | undefined> {
    const { root } = environment.config;
    const seen = new Set<string>();
    const follow = async (url: string, file: string): Promise<string | undefined> => {
      if (seen.has(file)) return undefined;
      seen.add(file);
      files.add(file);
      used.add(file);
      const imports = await importsOf(file, environment);
      let code = '';
      try {
        code = (await environment.transformRequest(url))?.code ?? '';
      } catch (error) {
        environment.logger.error(error instanceof Error ? error.message : String(error), { timestamp: true });
        return reasonOf(error, file, root);
      }
      for (const source of imports) known.add(importKey(source, file));
      const module = await environment.moduleGraph.getModuleByUrl(url);
      const problems = await Promise.all(
        [...(module?.importedModules ?? [])].flatMap((imported) =>
          // A stylesheet may wait until nothing else is being loaded, this module included. What the code does not name
          // is a file, or a pattern for files, that the module only watches.
          isCSSRequest(imported.url) ||
          !code.includes(imported.url.replace(/\?.*$/, '')) ||
          !imported.file ||
          imported.file.includes('/node_modules/')
            ? []
            : [follow(imported.url, imported.file)],
        ),
      );
      return problems.find((problem) => problem !== undefined);
    };
    const problems = await Promise.all(
      entries.map((file) => follow(file.startsWith(`${root}/`) ? file.slice(root.length) : `/@fs/${file}`, file)),
    );
    return problems.find((problem) => problem !== undefined);
  }

  /**
   * The first library the editor does not have yet, and the file that uses it: `changed` or any other of the site's
   * files, since an earlier change may still be waiting. Found by reading, because Vite bundles a library as soon as it
   * compiles a file that imports it.
   */
  async function newLibrary(
    environment: DevEnvironment,
    changed: string,
  ): Promise<{ file: string; library: string } | undefined> {
    const seen = new Set([changed, ...entries]);
    // Grows while it is walked.
    for (const file of seen) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- each file names the next ones.
      for (const source of await importsOf(file, environment)) {
        const isKnown = known.has(importKey(source, file));
        if (isInstalled(source, file)) {
          if (isKnown || environment.depsOptimizer?.metadata.optimized[source]) continue;
          return { file, library: source };
        }
        // oxlint-disable-next-line eslint/no-await-in-loop -- as above.
        const id = (await environment.pluginContainer.resolveId(source, file))?.id;
        // A known import that was not followed is one only for types.
        if (id && !id.includes('/node_modules/') && (files.has(id) || !isKnown)) seen.add(id);
      }
    }
    return undefined;
  }

  /** Notes what the files use now: once a change takes that away, Vite no longer knows what it was for. */
  function rememberUsed({ moduleGraph }: DevEnvironment): void {
    // Grows while it is walked.
    for (const file of used) {
      for (const module of moduleGraph.getModulesByFile(file) ?? []) {
        for (const { file: next } of module.importedModules) {
          // Tailwind makes a stylesheet watch every file with class names, also those of the site's pages.
          if (next && (!isCSSRequest(file) || isCSSRequest(next))) used.add(next);
        }
      }
    }
  }

  /**
   * Whether the editor no longer uses `module`: Vite would load every page again for a change that ends there. Not for
   * a stylesheet that takes in its own changes, and one without an importer is what a script tag of a site page loads.
   */
  function isUnused(module: EnvironmentModuleNode): boolean {
    return (
      module.importers.size === 0 &&
      module.file !== null &&
      used.has(module.file) &&
      !(module.isSelfAccepting && isCSSRequest(module.url))
    );
  }

  return {
    name: 'conloca-site-render',
    apply: 'serve',
    resolveId(id) {
      return id === VIRTUAL_SITE_RENDER ? RESOLVED_SITE_RENDER : null;
    },
    async load(id) {
      if (id !== RESOLVED_SITE_RENDER) return null;
      const problem = this.environment.mode === 'dev' ? await compile(this.environment) : undefined;
      return problem === undefined
        ? generateSiteRenderModule(fragmentComponentsPath, editorFrames)
        : `throw new Error(${JSON.stringify(problem)});`;
    },
    async hotUpdate({ file, modules, timestamp }) {
      const { environment } = this;
      if (environment.name !== 'client') return undefined;
      const siteRender = environment.moduleGraph.getModuleById(RESOLVED_SITE_RENDER);
      // No editor has asked for it since the server started.
      if (!siteRender) return undefined;
      rememberUsed(environment);
      // A new file has no module yet: those are of the files that were waiting for it.
      const isFile = (module: EnvironmentModuleNode) => module.file !== null && files.has(module.file);
      const isOurs = (module: EnvironmentModuleNode) =>
        isFile(module) ||
        // A plain stylesheet takes in its own changes, and Vite replaces only the styles.
        (!module.isSelfAccepting && leadsTo(module, (end) => end === siteRender || isFile(end) || isUnused(end)));
      if (!files.has(file) && !modules.some(isOurs)) return undefined;
      // What is not behind the editor's module goes out also while that waits: a site page shows the site's stylesheet.
      const others = modules.filter((module) => !isOurs(module));
      const invalidated = new Set<typeof siteRender>();
      for (const module of [...modules, siteRender]) {
        environment.moduleGraph.invalidateModule(module, invalidated, timestamp, true);
      }
      const added = await newLibrary(environment, file);
      if (added !== undefined) {
        const place = normalizePath(relative(environment.config.root, added.file));
        environment.logger.warn(`${place} now uses ${added.library}. Load the editor again to see the change there.`, {
          timestamp: true,
        });
        return others;
      }
      if ((await compile(environment)) !== undefined) return others;
      return [...modules.filter((module) => !leadsTo(module, isUnused)), siteRender];
    },
  };
}
