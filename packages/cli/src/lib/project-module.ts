/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- a module namespace has whatever exports the installed version ships; callers narrow the ones they use. */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { messageOf } from './message-of.js';

/**
 * Whether a node_modules folder the project resolves from holds the package of `specifier`. The runtime remembers a
 * failed resolve for the whole process, so asking it before `connect` installs the package would hide it afterwards.
 */
function isInstalled(resolver: NodeJS.RequireResolve, specifier: string): boolean {
  // Yarn's Plug'n'Play has no node_modules; its own resolver answers.
  if (process.versions.pnp !== undefined) return true;
  const name = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  return resolver.paths(specifier)?.some((folder) => existsSync(join(folder, name))) === true;
}

/**
 * A module as the project itself installs it, so its rules match the version the site builds with. Resolution
 * starts at the project, never at the CLI's own install.
 */
export async function importFromProject(
  projectDir: string,
  specifier: string,
): Promise<Record<string, unknown> | 'missing' | Error> {
  const { resolve } = createRequire(join(projectDir, 'package.json'));
  if (!isInstalled(resolve, specifier)) return 'missing';
  let entry: string;
  try {
    entry = resolve(specifier);
  } catch {
    return 'missing';
  }
  try {
    // Dynamic on purpose: the module path is the project's install, known only at run time.
    return await import(pathToFileURL(entry).href);
  } catch (error) {
    return new Error(messageOf(error));
  }
}
