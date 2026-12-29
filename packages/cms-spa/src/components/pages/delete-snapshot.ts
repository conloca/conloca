import { contentEtag, getContentAPIClient } from '@conloca/content-api-client';

/**
 * The snapshot the server checks every locale file against. The listing defers the etag of a large imported file
 * (''), so those come from a fresh read, which must show the same locales and versions the list did: an etag the
 * list deferred is vouched for only by an unchanged modification time. A deferred locale the read leaves out is a
 * file no read can parse (a large import broken after its indexed head); it keeps its '' and the server's check of
 * the locked files decides, so such an entry can still be deleted.
 */
export const deleteSnapshot = async (
  id: string,
  listed: Record<string, string>,
  listedModified: Record<string, string>,
): Promise<string | null> => {
  if (!Object.values(listed).includes('')) return contentEtag(listed);
  const fresh = await getContentAPIClient().getContent(id);
  if (!fresh) return null;
  const listedLocales = Object.keys(listed);
  const sameVersions =
    Object.keys(fresh.locales).every((locale) => locale in listed) &&
    listedLocales.every((locale) => {
      const version = fresh.locales[locale];
      if (!version) return listed[locale] === '';
      return listed[locale] === '' ? version.modified === listedModified[locale] : listed[locale] === version.etag;
    });
  if (!sameVersions) return null;
  return contentEtag(Object.fromEntries(listedLocales.map((locale) => [locale, fresh.locales[locale]?.etag ?? ''])));
};
