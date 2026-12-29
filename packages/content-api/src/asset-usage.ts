import type { AssetUsage } from './asset-types.js';
import type { ContentAPI } from './content-api.interface.js';
import type { ContentManifest } from './types.js';

/** What the usage scan reads: the sites, each entry language, and a listing that may arrive asynchronously. */
export interface AssetUsageSource {
  sitesConfig: ContentAPI['sitesConfig'];
  getLocalized: ContentAPI['getLocalized'];
  listAllContent(): Iterable<ContentManifest> | AsyncIterable<ContentManifest>;
}

/**
 * Every page, fragment and data entry language whose meta or content links to an asset. The editor
 * links an asset as `<assetRefBase>/<path>`, `/assets/<path>` by default; only that link standing whole
 * counts, so `/assets/trip/beach.png` is no use of `beach.png` and neither is `/assets/my-beach.png` or
 * `/assets/beach.png.bak`. A full URL such as `https://…/assets/beach.png` never counts, even one to this
 * site, whose address is not known here.
 */
export async function findAssetUsage(
  api: AssetUsageSource,
  path: string,
  assetRefBase = '/assets',
): Promise<AssetUsage[]> {
  const link = `${assetRefBase}/${path.replace(/^\/+|\/+$/g, '')}`;
  const whole = new RegExp(`(?<![\\w.~%/-])${escaped(link)}(?![\\w./-])`);
  return usageIn(api, (text) => whole.test(text));
}

/**
 * Every page and fragment language that places the fragment `id`: as the `fragmentId` of a block or of a component in
 * MDX, or as its own `Fragment_<id>` block. Fails when one of them cannot be read, as it may place the fragment too.
 */
export async function findFragmentUsage(api: AssetUsageSource, id: string): Promise<AssetUsage[]> {
  const inText = new RegExp(`\\bfragmentId["']?\\s*[=:]\\s*\\{?\\s*(["'\`])${escaped(id)}\\1`);
  return usageIn(
    api,
    (text, key) =>
      (key === 'fragmentId' && text === id) || (key === 'type' && text === `Fragment_${id}`) || inText.test(text),
    { skip: (manifest) => manifest.kind === 'data' || manifest.id === id, needsAll: true },
  );
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How many entries are read at a time. */
const READS = 8;

/** Each language of the listed entries with a string that `matches`. With `needsAll`, one that is not found fails it. */
async function usageIn(
  api: AssetUsageSource,
  matches: Matches,
  { skip, needsAll }: { skip?: (manifest: ContentManifest) => boolean; needsAll?: boolean } = {},
): Promise<AssetUsage[]> {
  const usage: AssetUsage[] = [];
  const severalSites = Object.keys(api.sitesConfig.sites).length > 1;
  // Listed first: reading an entry can re-index it, which must not disturb the listing being walked
  const versions: { manifest: ContentManifest; locale: string }[] = [];
  for await (const manifest of api.listAllContent()) {
    if (skip?.(manifest)) continue;
    for (const locale of Object.keys(manifest.locales)) versions.push({ manifest, locale });
  }
  for (let start = 0; start < versions.length; start += READS) {
    // oxlint-disable-next-line no-await-in-loop -- a site's entries are read a few at a time, never all at once.
    const entries = await Promise.all(
      versions.slice(start, start + READS).map(({ manifest, locale }) => api.getLocalized(manifest.id, locale)),
    );
    for (const [i, entry] of entries.entries()) {
      const { manifest, locale } = versions[start + i];
      if (!entry && needsAll) throw new Error(`${manifest.collection}/${manifest.id} (${locale}) could not be read`);
      if (!entry) continue;
      const { meta, content, pathname, name } = entry.localized;
      const field = fieldWith({ meta, content }, matches);
      if (field) {
        const where = pathname ?? (name ? `${entry.collection}/${name}` : entry.id);
        const site = severalSites && entry.site ? `${entry.site}: ` : '';
        usage.push({ page: `${site}${where} (${locale})`, field });
      }
    }
  }
  return usage;
}

/** Whether a string is a use; `key` is the name of the field holding it. */
type Matches = (text: string, key: string) => boolean;

/** The path of the first string field in `value` that `matches`, e.g. `meta.ogImage`. */
function fieldWith(value: unknown, matches: Matches, path = '', key = ''): string | null {
  if (typeof value === 'string') return matches(value, key) ? path : null;
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const found = fieldWith(item, matches, `${path}[${i}]`, key);
      if (found) return found;
    }
  } else if (value && typeof value === 'object') {
    for (const [name, item] of Object.entries(value)) {
      const found = fieldWith(item, matches, path ? `${path}.${name}` : name, name);
      if (found) return found;
    }
  }
  return null;
}
