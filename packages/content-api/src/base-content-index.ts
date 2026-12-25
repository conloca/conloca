import { localesOf } from './content-utils.js';
import type { ContentData, ContentIdentity, ContentManifest, LocaleVersion } from './types.js';

/**
 * Base class for content indexes (fragments, data)
 * Maintains collection->name->locale lookups with V8-optimized structures
 */
export class BaseContentIndex {
  // Primary index: id -> ContentManifest
  protected index: Map<string, ContentManifest> = new Map();

  // Content cache: id -> locale -> content (for small files)
  protected contentCache: Map<string, Record<string, ContentData | null>> = new Map();

  // Name index: collection -> name -> locale -> ContentManifest
  // By locale, because two files with one name in two languages may hold an id each
  protected nameIndex: Map<string, Map<string, Map<string, ContentManifest>>> = new Map();

  // Collections used
  readonly collections: Set<string> = new Set();

  /**
   * Add or update content in the index
   * Merges manifest locales and updates content cache if provided
   */
  addContent(identity: ContentIdentity, localeVersion: LocaleVersion, content?: ContentData | null): void {
    // Get existing manifest
    const existing = this.index.get(identity.id);
    const locale = localeVersion.locale;

    if (existing) {
      // Update single locale
      const existingLocale = existing.locales[locale];
      const renamed = existingLocale !== undefined && existingLocale.name !== localeVersion.name;
      if (renamed) this.removeName(existing, existingLocale);
      if (!existingLocale || renamed || existingLocale.etag !== localeVersion.etag) {
        existing.locales[locale] = localeVersion;
      }
    } else {
      // New content - create ContentManifest with single locale
      const newManifest: ContentManifest = {
        id: identity.id,
        type: identity.type,
        kind: identity.kind,
        site: identity.site,
        collection: identity.collection,
        locales: {
          [locale]: localeVersion,
        },
      };

      this.index.set(identity.id, newManifest);
      this.collections.add(identity.collection);
    }

    // Update content cache if provided
    if (content !== undefined) {
      const existingCache = this.contentCache.get(identity.id);
      if (existingCache) {
        // Update single locale content
        existingCache[locale] = content;
      } else {
        this.contentCache.set(identity.id, { [locale]: content });
      }
    }

    // Update name index
    const manifestToIndex = existing || this.index.get(identity.id)!;
    if (localeVersion.name) {
      let names = this.nameIndex.get(identity.collection);
      if (!names) {
        names = new Map();
        this.nameIndex.set(identity.collection, names);
      }
      const byLocale = names.get(localeVersion.name);
      if (byLocale) byLocale.set(locale, manifestToIndex);
      else names.set(localeVersion.name, new Map([[locale, manifestToIndex]]));
    }
  }

  /** Frees the name of one locale of `manifest`, unless another entry's file has it by now. */
  private removeName(manifest: ContentManifest, { name, locale }: LocaleVersion): void {
    const names = this.nameIndex.get(manifest.collection);
    const byLocale = name ? names?.get(name) : undefined;
    if (!name || byLocale?.get(locale)?.id !== manifest.id) return;
    byLocale.delete(locale);
    if (byLocale.size === 0) names?.delete(name);
  }

  /**
   * Remove a specific locale from an entry
   */
  removeLocale(id: string, locale: string): void {
    const manifest = this.index.get(id);
    const localeVersion = manifest?.locales[locale];
    if (!manifest || !localeVersion) return;

    this.removeName(manifest, localeVersion);

    // Remove locale from manifest
    manifest.locales[locale] = undefined;

    // Remove from content cache
    const contentCache = this.contentCache.get(id);
    if (contentCache) {
      delete contentCache[locale];
    }

    // If no defined locales left, remove the entire entry
    const remainingLocales = Object.values(manifest.locales).filter((v) => v !== undefined);
    if (remainingLocales.length === 0) {
      this.removeEntry(id);
    }
  }

  /**
   * Remove an entry from the index
   */
  removeEntry(id: string): void {
    const manifest = this.index.get(id);
    if (!manifest) return;

    // Remove from name index
    for (const localeVersion of localesOf(manifest)) this.removeName(manifest, localeVersion);

    // Remove from primary index
    this.index.delete(id);

    // Remove from content cache
    this.contentCache.delete(id);
  }

  /**
   * Get cached content for a specific locale
   */
  getCachedContent(id: string, locale: string): ContentData | null {
    const localeContent = this.contentCache.get(id);
    return localeContent?.[locale] || null;
  }

  /**
   * Get content manifest
   */
  getManifest(id: string): ContentManifest | null {
    return this.index.get(id) || null;
  }

  /**
   * Find entry by name. With a `locale`, the entry whose file in that locale has the name comes first,
   * then one that has the name in another locale and also exists in this one.
   */
  getByName(collection: string, name: string, locale?: string): ContentManifest | null {
    const byLocale = this.nameIndex.get(collection)?.get(name);
    if (!byLocale) return null;

    const named = locale ? byLocale.get(locale) : undefined;
    if (named) return named;
    for (const manifest of byLocale.values()) {
      if (!locale || manifest.locales[locale]) return manifest;
    }
    return null;
  }

  /**
   * Every entry of `collection` named `name` in some locale, in any letter case: their files
   * ('Hero.en.mdx', 'hero.en.mdx') are one file on a case-insensitive disk, the default on macOS
   * and Windows.
   */
  *getAllByNameInAnyCase(collection: string, name: string): Generator<ContentManifest> {
    const folded = name.toLowerCase();
    for (const [other, byLocale] of this.nameIndex.get(collection) ?? []) {
      if (other.toLowerCase() === folded) yield* new Set(byLocale.values());
    }
  }

  /**
   * Generator for all manifests
   */
  *getAllManifests(): Generator<ContentManifest> {
    for (const manifest of this.index.values()) {
      yield manifest;
    }
  }

  /**
   * Generator for manifests by locale
   */
  *getManifestsByLocale(locale: string): Generator<ContentManifest> {
    for (const manifest of this.index.values()) {
      if (manifest.locales[locale]) {
        yield manifest;
      }
    }
  }

  /**
   * Generator for manifests by collection
   */
  *getManifestsByCollection(collection: string): Generator<ContentManifest> {
    for (const manifest of this.index.values()) {
      if (manifest.collection === collection) {
        yield manifest;
      }
    }
  }

  /**
   * Get the count of indexed content entries (unique IDs)
   */
  get entryCount(): number {
    return this.index.size;
  }

  /**
   * Clear all indexes
   */
  clear(): void {
    this.index.clear();
    this.contentCache.clear();
    this.nameIndex.clear();
    this.collections.clear();
  }
}
