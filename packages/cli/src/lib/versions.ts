import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isRecord } from './is-record.js';
import { type PackageManager, packageManagerCommands } from './package-manager.js';

/** The first `@conloca/cloud-astro` release that renders drafts in the site's own build (d8). */
export const D8_SINCE = '0.2.6-next.0';

/** The installed version of `name`, looking up from the project to the install folder; null when it is not there. */
export async function installedVersion(name: string, projectDir: string, installDir: string): Promise<string | null> {
  for (let dir = projectDir; ; dir = dirname(dir)) {
    // oxlint-disable-next-line no-await-in-loop -- the nearest node_modules wins, as Node resolves it.
    const version = await readFile(join(dir, 'node_modules', name, 'package.json'), 'utf8').then(
      (text) => {
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch {
          return undefined;
        }
        if (!isRecord(value)) return undefined;
        return typeof value.version === 'string' ? value.version : null;
      },
      () => undefined,
    );
    if (version !== undefined) return version;
    if (dir === installDir || dir === dirname(dir)) return null;
  }
}

const NUMERIC = /^\d+$/;

/** Compare two prerelease identifiers: numeric ones by value and before alphanumeric ones. */
function compareIdentifiers(a: string, b: string): number {
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Order two versions by semver precedence; negative when `a` comes first, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const [aCore = '', ...aPre] = a.split('+')[0]?.split('-') ?? [];
  const [bCore = '', ...bPre] = b.split('+')[0]?.split('-') ?? [];
  const aParts = aCore.split('.').map(Number);
  const bParts = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (aParts[i] ?? 0) - (bParts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Rejoin on '-' since hyphens are legal inside prerelease identifiers.
  const aIds = aPre.length > 0 ? aPre.join('-').split('.') : [];
  const bIds = bPre.length > 0 ? bPre.join('-').split('.') : [];
  // A release sorts after any of its prereleases.
  if (aIds.length === 0 || bIds.length === 0) return bIds.length - aIds.length;
  for (let i = 0; i < Math.min(aIds.length, bIds.length); i++) {
    const diff = compareIdentifiers(aIds[i] ?? '', bIds[i] ?? '');
    if (diff !== 0) return diff;
  }
  return aIds.length - bIds.length;
}

/** The version a dependency spec starts from, or null for a tag such as `latest` or `*`. */
export function versionFloor(spec: string): string | null {
  return spec.match(/\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?/)?.[0] ?? null;
}

/**
 * The notice that npm has a newer CLI than `ours`, with the command that runs `args` on it. Null when there is none,
 * and when npm cannot be asked or takes over a second: a command never fails or waits for this.
 */
export async function newerVersionNotice(ours: string, pm: PackageManager, args: string[]): Promise<string | null> {
  const registry = (process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '');
  let latest: unknown;
  try {
    const response = await fetch(`${registry}/@conloca/cli/latest`, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return null;
    latest = await response.json();
  } catch {
    return null;
  }
  if (!isRecord(latest) || typeof latest.version !== 'string') return null;
  const { version } = latest;
  // The version goes into a command people paste, so it must be nothing but a version.
  if (versionFloor(version) !== version || compareVersions(version, ours) <= 0) return null;
  const typed = args.map((arg) => (/\s/.test(arg) ? `'${arg}'` : arg)).join(' ');
  return `Conloca ${version} is out, this is ${ours}. To use the new one: ${packageManagerCommands(pm).dlx} @conloca/cli@${version} ${typed}`;
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;

/** The dependency sections of a parsed `package.json`, still unchecked. */
interface DependencySections {
  dependencies?: unknown;
  devDependencies?: unknown;
  optionalDependencies?: unknown;
}

/** Every `@conloca/*` entry in a package manifest with the section it sits in. */
export function conlocaDependencies(
  manifest: DependencySections,
): { section: (typeof SECTIONS)[number]; name: string; spec: string }[] {
  return SECTIONS.flatMap((section) => {
    const deps = manifest[section];
    if (!isRecord(deps)) return [];
    return Object.entries(deps).flatMap(([name, spec]) =>
      name.startsWith('@conloca/') && typeof spec === 'string' ? [{ section, name, spec }] : [],
    );
  });
}
