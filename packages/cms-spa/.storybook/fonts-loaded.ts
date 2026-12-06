/** The kit's two font families, drawn in Latin text. */
export const kitFonts = ['1em "Conloca Inter"', '1em "Conloca Roboto Mono"'] as const;

/**
 * Loads the kit fonts before a story renders. A face is fetched only once text uses it, so on a busy machine it could
 * arrive between a story's two measurements and move every label after the first.
 */
export async function loadKitFonts(): Promise<void> {
  await Promise.all(kitFonts.map((font) => document.fonts.load(font, 'a')));
}
