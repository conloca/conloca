import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import type { ASTNode } from 'magicast';
import { containsOutsideStrings, stripComments } from './config-text.js';
import {
  ASTRO_CONFIG_FILES,
  configObject,
  exportedObject,
  parseConfig,
  property,
  stringValue,
} from './connect/astro-config.js';

/** Root folders that hold installed dependencies or build output, in report order. */
export const GENERATED_FOLDERS = [
  'node_modules',
  'dist',
  'build',
  '.astro',
  '.next',
  '.nuxt',
  '.output',
  '.vercel',
  '.netlify',
  '.turbo',
  '.cache',
  'coverage',
  'vendor',
];

/**
 * Astro's `srcDir`, relative to the project with `/` between folders: 'src' unless astro.config sets another, '' for
 * the project folder itself. Null when the config sets it out of sight, by a variable, a function or a spread.
 */
export async function sourceFolderOf(projectDir: string): Promise<string | null> {
  const configFile = ASTRO_CONFIG_FILES.map((name) => join(projectDir, name)).find((path) => existsSync(path));
  if (configFile === undefined) return 'src';
  const text = await readFile(configFile, 'utf8').catch(() => '');
  let program: ASTNode | undefined;
  try {
    program = parseConfig(text).$ast;
  } catch {
    program = undefined;
  }
  const config = program?.type === 'Program' ? exportedObject(program) : null;
  const option = config === null ? undefined : property(config, 'srcDir')?.value;
  if (option !== undefined) {
    const value = stringValue(option);
    return value === undefined ? null : relative(projectDir, resolve(projectDir, value)).split(sep).join('/');
  }
  if (program?.type === 'Program' && configObject(program) !== null) return 'src';
  // Part of the config is made elsewhere. A site with a src folder and no word of srcDir has the default.
  const named = config === null && containsOutsideStrings(stripComments(text), 'srcDir');
  return named || !existsSync(join(projectDir, 'src')) ? null : 'src';
}

/** Every file in the source folder, relative to it. In the project folder itself, only what is not generated or public. */
export async function sourceFilesOf(projectDir: string, folder: string): Promise<string[]> {
  if (folder !== '') return readdir(join(projectDir, folder), { recursive: true });
  const names = await readdir(projectDir);
  const nested = await Promise.all(
    names
      .filter((name) => !name.startsWith('.') && name !== 'public' && !GENERATED_FOLDERS.includes(name))
      .map(async (name) => {
        if (!(await stat(join(projectDir, name))).isDirectory()) return [name];
        const files = await readdir(join(projectDir, name), { recursive: true });
        return files.map((file) => join(name, file));
      }),
  );
  return nested.flat();
}
