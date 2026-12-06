/** The editor's own language: what its words, language names and dates are written in. */
export const UI_LOCALE = 'en';

/**
 * A language's name ("Georgian" for `ka`) in `uiLocale`, the editor's own language by default, from the browser's
 * language names; the code itself where the browser has no name for it.
 */
export function localeLabel(code: string, uiLocale = UI_LOCALE): string {
  try {
    return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code) || code;
  } catch {
    return code;
  }
}
