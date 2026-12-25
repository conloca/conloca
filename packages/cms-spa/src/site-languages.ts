import { getContentAPIClient, type SitesConfig, useSitesConfig } from '@conloca/content-api-client';
import { useMemo } from 'react';
import { localeLabel } from './components/data/locale-label.js';
import { getUIConfig, inEditorFrame, type UIConfig } from './ui-config.js';

/** The languages the site is set up in, and the one it uses when none is chosen. */
export type SiteLanguages = NonNullable<UIConfig['locales']>;

/** How long Create waits for the branch's languages before it says they cannot be read. */
const READ_WAIT_MS = 10_000;

/** The languages a sites.json gives; none when it names no site, as an older host answers a failed read. */
function languagesOf({ sites, globalLocales }: SitesConfig): SiteLanguages | undefined {
  const site = sites.default ?? Object.values(sites)[0];
  if (!site) return undefined;
  const list = globalLocales.length > 0 ? globalLocales : site.locales;
  const { defaultLocale } = site;
  return { list: list.includes(defaultLocale) ? list : [defaultLocale, ...list], defaultLocale };
}

/**
 * The site's languages. In a parent frame the branch's own list, read here, wins over the ones the page started with,
 * which may be another branch's; until it arrives, or while it cannot be read, those stand in. `undefined`: not known.
 */
export function useSiteLanguages(): SiteLanguages | undefined {
  const { data } = useSitesConfig({ enabled: inEditorFrame() });
  const answered = useMemo(() => data && languagesOf(data), [data]);
  return (inEditorFrame() ? answered : undefined) ?? getUIConfig().locales;
}

/** Why nothing new can be made in `locale`: the site does not have it (a page moved to an entry's leftover file). */
export function offSiteReason(locale: string, languages: SiteLanguages | undefined): string | undefined {
  if (!languages || languages.list.includes(locale)) return undefined;
  // A site of one language works in its default, whatever its list says.
  return languages.list.length > 1 || locale !== languages.defaultLocale
    ? `${localeLabel(locale)} isn't one of your site's languages`
    : undefined;
}

/** The open site's sites.json, read now; none when the read fails or no answer comes in time. */
async function readSites(): Promise<SitesConfig | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('The site list took too long to load')), READ_WAIT_MS);
  });
  try {
    return await Promise.race([getContentAPIClient().getSitesConfig(), expired]);
  } catch (error) {
    // The author is only told to try again; the reason goes to the console for whoever debugs it.
    console.error('[Conloca] The site list failed to load:', error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Answers the language something new is written in: `chosen`, else the site's default. The server takes a data entry or
 * a fragment in any language, so in a parent frame the branch's own list decides, read first when it has not arrived.
 * Rejects with why nothing may be written.
 */
export function useNewContentLocale(): (chosen?: string) => Promise<string> {
  const { data } = useSitesConfig({ enabled: inEditorFrame() });
  return async (chosen) => {
    let languages = getUIConfig().locales;
    if (inEditorFrame()) {
      const sites = data ?? (await readSites());
      languages = sites && (languagesOf(sites) ?? languages);
      if (!languages) throw new Error("Couldn't read your site's languages. Try again.");
    }
    const locale = chosen ?? languages?.defaultLocale ?? languages?.list[0] ?? 'en';
    const refusal = offSiteReason(locale, languages);
    if (refusal) throw new Error(refusal);
    return locale;
  };
}
