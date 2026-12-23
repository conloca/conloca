import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { type ASTNode, type ProxifiedModule, parseModule } from 'magicast';
import {
  CONTENT_CONFIG_TEMPLATE,
  DATA_SCHEMAS_TEMPLATE,
  TYPIA_TSCONFIG_TEMPLATE,
  TYPIA_VITE_TEMPLATE,
} from '../../templates/project-files.js';
import { containsOutsideStrings, stripComments } from '../config-text.js';
import { isRecord } from '../is-record.js';
import { NATIVE_TYPESCRIPT_RANGE, THIRD_PARTY_VERSIONS } from '../project-template.js';
import { installedVersion } from '../versions.js';
import {
  ASTRO_CONFIG_FILES,
  DEFAULT_SCHEMAS_PATH,
  objectProperties,
  printModule,
  wireDataSchemaOptions,
} from './astro-config.js';
import type { FileEdit, StepResult } from './step.js';

/** The wiring's edits plus the packages to add to `dependencies`; nothing is written or installed. */
export interface DataSchemasWiring extends StepResult {
  packages: [name: string, range: string][];
}

/** What typia-vite.mjs compiles the default schemas with, sorted by name. */
const TYPIA_PACKAGES = ['@ttsc/unplugin', 'ttsc', 'typia'] as const;

/** ttsc compiles with native TypeScript (7+) only; a site not declaring one typia compiles with gets it aliased. */
const NATIVE_TYPESCRIPT: [string, string] = ['@typescript/native', `npm:typescript@${NATIVE_TYPESCRIPT_RANGE}`];

/** The lowest TypeScript both ttsc's peer range and @astrojs/check's accept. */
const LEGACY_TYPESCRIPT: [string, string] = ['typescript', '^6.0.3'];

/** A range or version of TypeScript that is 7.0 and nothing newer. */
const ONLY_7_0 = /^[~=]?7\.0(\.[\dx*]+)?$/;

/**
 * The TypeScript 7 installed as `name`, else the declared `range`, when the site's typia does not compile with it;
 * null when it does. Only typia 14 is held to 7.0: a site on a newer one chose its own TypeScript.
 */
async function unusableNative(
  projectDir: string,
  declared: Record<string, string>,
  name: string,
  range: string,
): Promise<string | null> {
  if (!/^[~^=]?14\b/.test(declared.typia ?? THIRD_PARTY_VERSIONS.typia)) return null;
  const version = (await installedVersion(name, projectDir, resolve('/'))) ?? range;
  return ONLY_7_0.test(version) ? null : version;
}

/**
 * The TypeScript packages ttsc needs beside what the site declares: none when the site declares a TypeScript 7 typia
 * compiles with, or aliases it (ttsc skips an alias below 7); else the native alias, which ttsc prefers to the site's
 * own `typescript`, raising TypeScript 5 to 6 so ttsc's peer is met. `needs-you` when the site aliases a TypeScript 7
 * typia does not compile with: that version is the site's to change.
 * Never ttsc's peer alone: a TypeScript below 7 already installed (a workspace root's, a dependency's) stands in for
 * it, so 7 never arrives.
 */
async function typescriptPackages(
  projectDir: string,
  declared: Record<string, string>,
): Promise<[string, string][] | StepResult> {
  // An alias with no parseable major (`latest`) may well be 7, and a second one would make ttsc refuse both.
  const alias = Object.entries(declared).find(
    ([, spec]) => spec.startsWith('npm:typescript@') && !(Number(spec.match(/^npm:typescript@\D*(\d+)/)?.[1]) < 7),
  );
  if (alias !== undefined) {
    const [name, spec] = alias;
    const unusable = await unusableNative(projectDir, declared, name, spec.slice('npm:typescript@'.length));
    if (unusable === null) return [];
    return {
      state: 'needs-you',
      message: `package.json installs TypeScript ${unusable} as ${name}, which typia 14 does not compile with: change it to this, install, then run the command again`,
      lines: [`"${name}": "npm:typescript@${NATIVE_TYPESCRIPT_RANGE}"`],
      edits: [],
    };
  }
  const spec = declared.typescript;
  // Undeclared beside @astrojs/check, npm installs the TypeScript 6 that check's peer allows.
  const major = spec !== undefined ? Number(spec.match(/\d+/)?.[0]) : '@astrojs/check' in declared ? 0 : Number.NaN;
  if (major >= 7 && (await unusableNative(projectDir, declared, 'typescript', spec)) === null) return [];
  return major < 6 ? [LEGACY_TYPESCRIPT, NATIVE_TYPESCRIPT] : [NATIVE_TYPESCRIPT];
}

const CONTENT_SOURCE = '@conloca/astro-cms/node/content';

/** Declare the data collections in the content config Astro loads, importing `dataSchemas` from `schemasPath`. */
async function contentConfigStep(projectDir: string, schemasPath: string): Promise<StepResult> {
  // Lazy, as in doctor: only the commands that read a site's config load @conloca/astro-cms.
  const { findContentConfig } = await import('@conloca/astro-cms/checks');
  const found = findContentConfig(projectDir);
  const path = found ?? join(projectDir, 'src', 'content.config.ts');
  const target = relative(dirname(path), resolve(projectDir, schemasPath).replace(/\.[cm]?[jt]sx?$/, ''));
  const specifier = target.startsWith(`..${sep}`) ? target.split(sep).join('/') : `./${target.split(sep).join('/')}`;
  if (found === null) {
    const after = CONTENT_CONFIG_TEMPLATE.replace("'./schemas/data'", `'${specifier}'`);
    return {
      state: 'changed',
      message: `writes ${relative(projectDir, path)}`,
      edits: [{ path, before: null, after }],
    };
  }
  const text = await readFile(found, 'utf8');
  const name = relative(projectDir, found);
  if (containsOutsideStrings(stripComments(text), 'conlocaData(')) {
    return { state: 'done', message: `${name} already declares the data collections`, edits: [] };
  }
  let mod: ProxifiedModule | undefined;
  try {
    mod = parseModule(text);
  } catch {
    mod = undefined;
  }
  const program: ASTNode | undefined = mod?.$ast;
  const declarations =
    program?.type === 'Program'
      ? program.body.flatMap((statement) =>
          statement.type === 'ExportNamedDeclaration' && statement.declaration?.type === 'VariableDeclaration'
            ? statement.declaration.declarations
            : [],
        )
      : [];
  const init = declarations.find((d) => d.id.type === 'Identifier' && d.id.name === 'collections')?.init;
  if (mod === undefined || init?.type !== 'ObjectExpression') {
    return {
      state: 'needs-you',
      message: `${name} has no plain \`export const collections = { ... }\` to declare the data collections in: add these lines`,
      lines: [
        `import { conlocaData } from '${CONTENT_SOURCE}';`,
        `import { dataSchemas } from '${specifier}';`,
        '',
        '// in export const collections = { ... }',
        '...conlocaData({ dataSchemas }),',
      ],
      edits: [],
    };
  }
  init.properties.push(...objectProperties('...conlocaData({ dataSchemas })'));
  mod.imports.$append({ from: CONTENT_SOURCE, imported: 'conlocaData', local: 'conlocaData' });
  mod.imports.$append({ from: specifier, imported: 'dataSchemas', local: 'dataSchemas' });
  return {
    state: 'changed',
    message: `declared the data collections in ${name}`,
    edits: [{ path: found, before: text, after: printModule(mod, text) }],
  };
}

/**
 * Wire a connected site for data entries and uploaded media: `schemasPath`, `assetsPath` and the Typia vite plugin in
 * astro.config, `conlocaData()` in the content config, the starter schema files, and the Typia packages. Writes and
 * installs nothing; existing files are never overwritten, and a site already wired comes back `done`.
 */
export async function wireDataSchemas(projectDir: string): Promise<DataSchemasWiring> {
  const configFile = ASTRO_CONFIG_FILES.map((name) => join(projectDir, name)).find((path) => existsSync(path));
  if (configFile === undefined) {
    return { state: 'failed', message: `no astro.config in ${projectDir}`, edits: [], packages: [] };
  }
  const text = await readFile(configFile, 'utf8');
  const options = wireDataSchemaOptions({ path: configFile, text });
  if (options.schemasPath === null || options.assetsPath === null) return { ...options, packages: [] };
  const { schemasPath, assetsPath } = options;
  const content = await contentConfigStep(projectDir, schemasPath);
  if (content.state === 'needs-you') return { ...content, packages: [] };

  // Keyed on the paths in use, not on what this run added, so a config wired by hand from the needs-you lines gets them too.
  const scaffold: [file: string, text: string][] = existsSync(resolve(projectDir, assetsPath))
    ? []
    : [[join(assetsPath, '.gitkeep'), '']];
  let packages: [string, string][] = [];
  if (schemasPath === DEFAULT_SCHEMAS_PATH) {
    scaffold.push(
      [schemasPath, DATA_SCHEMAS_TEMPLATE],
      ['typia-vite.mjs', TYPIA_VITE_TEMPLATE],
      ['tsconfig.typia.json', TYPIA_TSCONFIG_TEMPLATE],
    );
    const manifest: unknown = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8').catch(() => '{}'));
    const declared: Record<string, string> = {};
    const lists = isRecord(manifest) ? [manifest.dependencies, manifest.devDependencies].filter(isRecord) : [];
    for (const [name, range] of lists.flatMap((list) => Object.entries(list))) {
      if (typeof range === 'string') declared[name] = range;
    }
    const typescript = await typescriptPackages(projectDir, declared);
    if (!Array.isArray(typescript)) return { ...typescript, packages: [] };
    packages = [
      ...TYPIA_PACKAGES.filter((name) => !(name in declared)).map((name): [string, string] => [
        name,
        THIRD_PARTY_VERSIONS[name],
      ]),
      ...typescript,
    ];
  }
  const files: FileEdit[] = scaffold
    .map(([file, after]) => ({ path: resolve(projectDir, file), before: null, after }))
    .filter((edit) => !existsSync(edit.path));

  const edits = [...options.edits, ...content.edits, ...files];
  const notes = [options, content].filter((part) => part.edits.length > 0).map((part) => part.message);
  if (files.length > 0) notes.push(`writes ${files.map((edit) => relative(projectDir, edit.path)).join(', ')}`);
  if (packages.length > 0) notes.push(`adds ${packages.map(([name]) => name).join(', ')}`);
  return edits.length === 0 && packages.length === 0
    ? { state: 'done', message: 'the data schemas and the media folder are wired', edits, packages }
    : { state: 'changed', message: notes.join('; '), edits, packages };
}
