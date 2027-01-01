import { lstat, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject, JsonValue, SitesConfig } from '@conloca/content-api';
import { type ParseError, parse } from 'jsonc-parser';
import { isRecord } from './is-record.js';
import { messageOf } from './message-of.js';

/**
 * A new site's one language. Its routing serves a single locale, `en` unless
 * told otherwise, while the editor offers a version of each page in every
 * language listed here, so any other would collect translations no page shows.
 */
const DEFAULT_LOCALES = ['en'];

/** A sites.json listing only `siteName`, with the locales and default locale a new site gets. */
export function newSitesConfig(siteName: string): SitesConfig {
  return {
    sites: { [siteName]: { locales: [...DEFAULT_LOCALES], defaultLocale: 'en' } },
    globalLocales: [...DEFAULT_LOCALES],
  };
}

/** What a sites.json holds, whichever format it is in. */
export interface ParsedSites {
  /** The file's own settings with its sites under `sites`, as the current format keeps them. */
  config: JsonObject & { sites: JsonObject };
  /** The file is in the older format, which kept the site entries at the top level. */
  older: boolean;
}

/** Why `text` is no JSON, with the place: the runtime names none for some mistakes. */
function jsonProblem(text: string, reason: string): string {
  if (/line \d+ column \d+/u.test(reason)) return reason;
  const errors: ParseError[] = [];
  parse(text, errors, { disallowComments: true });
  const before = text.slice(0, errors[0]?.offset ?? 0).split('\n');
  return `${reason} (line ${before.length} column ${(before.at(-1) ?? '').length + 1})`;
}

/**
 * The sites and settings in `text`, the content of the sites.json at `path`. Throws, naming the file, on anything that
 * is not a map of sites: such a file holds settings its owner can still repair, so no command may treat it as missing.
 */
export function parseSites(text: string, path: string): ParsedSites {
  const refuse = (problem: string) => new Error(`${path} ${problem}. Fix the file, then run the command again.`);
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw refuse(`is not valid JSON: ${jsonProblem(text, messageOf(error))}`);
  }
  if (!isRecord(parsed)) {
    const found = Array.isArray(parsed) ? 'an array' : parsed === null ? 'null' : `a ${typeof parsed}`;
    throw refuse(`holds ${found}, not an object with "sites"`);
  }
  if (Object.hasOwn(parsed, 'sites')) {
    const { sites } = parsed;
    if (!isRecord(sites)) throw refuse('has a "sites" that is not an object of sites');
    const broken = Object.keys(sites).find((name) => !isRecord(sites[name]));
    if (broken !== undefined) throw refuse(`has a site "${broken}" that is not an object`);
    return { config: { ...parsed, sites }, older: false };
  }
  // Older format: every object is a site, and a setting such as globalLocales stays one.
  const entries = Object.entries(parsed);
  const sites = Object.fromEntries(entries.filter(([, value]) => isRecord(value)));
  const settings = Object.fromEntries(entries.filter(([, value]) => !isRecord(value)));
  return { config: { sites, globalLocales: [...DEFAULT_LOCALES], ...settings }, older: true };
}

/**
 * The text of `<contentPath>/sites.json`, or null when there is none yet. Throws, naming the file, when it is there but
 * cannot be read or is no map of sites. Every command that writes into a project asks this before its first write.
 */
export async function readExistingSites(contentPath: string): Promise<string | null> {
  const path = join(contentPath, 'sites.json');
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw new Error(`${path} cannot be read: ${messageOf(error)}`, { cause: error });
    }
    const link = await lstat(path).catch(() => null);
    if (link === null) return null;
    throw new Error(`${path} is a link to a file that does not exist`, { cause: error });
  }
  parseSites(text, path);
  return text;
}

/** The sites.json `text` with `siteName` added; null when it lists that site already. A null `text` is no file yet. */
export function withSite(text: string | null, siteName: string, path: string): string | null {
  const config = text === null ? newSitesConfig(siteName) : parseSites(text, path).config;
  // Own-key only: the site name is caller-supplied, so an inherited key like
  // `constructor` must not read as an already-listed site and skip the write.
  if (text !== null && Object.hasOwn(config.sites, siteName)) return null;
  const sites = { ...config.sites, ...newSitesConfig(siteName).sites };
  return `${JSON.stringify({ ...config, sites }, null, 2)}\n`;
}

export type EnsureSiteResult = {
  /** Path of the sites.json that was read or written. */
  path: string;
  /** Whether a sites.json was already there. */
  existed: boolean;
  /** False when the site was already listed, so nothing was written. */
  added: boolean;
};

/**
 * Record `siteName` in `<contentPath>/sites.json`, creating the file when it is
 * missing and migrating the older format that kept site entries at the top
 * level. A site that is already listed is left exactly as it is, so repeated
 * runs never clobber a hand-edited config, and a file that cannot be used
 * throws. `dryRun` answers the same and writes nothing.
 */
export async function ensureSiteInSitesConfig(
  contentPath: string,
  siteName: string,
  dryRun = false,
): Promise<EnsureSiteResult> {
  const path = join(contentPath, 'sites.json');
  const text = await readExistingSites(contentPath);
  const next = withSite(text, siteName, path);
  if (next !== null && !dryRun) await writeFile(path, next, 'utf-8');
  return { path, existed: text !== null, added: next !== null };
}

/** Every domain sites.json names, for Node's `security.allowedDomains`. */
export function siteDomainsOf(sitesText: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(sitesText);
  } catch {
    return [];
  }
  const sites = isRecord(parsed) && isRecord(parsed.sites) ? Object.values(parsed.sites) : [];
  const domains = sites.flatMap((site) =>
    isRecord(site) && isRecord(site.domains) ? Object.values(site.domains).filter((d) => typeof d === 'string') : [],
  );
  return [...new Set(domains)];
}
