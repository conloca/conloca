/**
 * WCAG relative luminance of an opaque `rgb(…)` colour, or the `color(srgb …)` a `color-mix()` computes to, as
 * `getComputedStyle` reports it.
 */
function luminance(color: string): number {
  const rgb = color
    .match(/rgba?\(([^)]+)\)/)?.[1]
    ?.split(',')
    .map((part) => Number.parseFloat(part) / 255);
  const srgb = color
    .match(/color\(srgb ([^)]+)\)/)?.[1]
    ?.split(' ')
    .map(Number.parseFloat);
  const channels = rgb ?? srgb;
  const alpha = color.match(/(?:\/\s*|rgba\((?:[^,]+,){3}\s*)([\d.]+)/)?.[1];
  if (!channels || (alpha !== undefined && Number.parseFloat(alpha) < 1)) {
    throw new Error(`not an opaque rgb colour: ${color}`);
  }
  const [r = 0, g = 0, b = 0] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two opaque `rgb(…)` colours. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** A computed `rgb(…)` or `color(srgb …)` colour as 0–1 channels and its alpha. */
function parse(color: string) {
  const rgb = color
    .match(/rgba?\(([^)]+)\)/)?.[1]
    .split(/[,/\s]+/)
    .filter(Boolean)
    .map(Number);
  if (rgb) return { c: rgb.slice(0, 3).map((v) => v / 255), a: rgb[3] ?? 1 };
  const srgb =
    color
      .match(/color\(srgb ([^)]+)\)/)?.[1]
      .split(/[/\s]+/)
      .filter(Boolean)
      .map(Number) ?? [];
  return { c: srgb.slice(0, 3), a: srgb[3] ?? 1 };
}

/** `fill` laid over the opaque `under`, for a translucent fill such as dark `bg-tint`. */
export function over(fill: string, under: string): string {
  const top = parse(fill);
  const base = parse(under);
  return `color(srgb ${top.c.map((v, i) => v * top.a + base.c[i] * (1 - top.a)).join(' ')})`;
}
