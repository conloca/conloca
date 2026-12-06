import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { Banner, Button } from './index.js';

const VARIANTS = ['info', 'warning', 'danger', 'success'] as const;
const LAYOUTS = ['strip', 'inline'] as const;

/** Each variant in both layouts, on the panel. */
function Banners() {
  return (
    <div data-testid="panel" className="flex flex-col gap-3 p-6 bg-panel">
      {LAYOUTS.flatMap((layout) =>
        VARIANTS.map((variant) => (
          <Banner
            key={`${layout}-${variant}`}
            data-testid={`${layout}-${variant}`}
            variant={variant}
            layout={layout}
            title={`${variant} title`}
            actions={
              <Button size="sm" variant="secondary">
                Act
              </Button>
            }
          >
            <span>{`${variant} body`}</span>
          </Banner>
        )),
      )}
    </div>
  );
}

const meta = {
  title: 'UI/Banner',
  render: () => <Banners />,
  // The theme lives on <html>, shared with every story in the preview; it goes back as it was.
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => root.classList.toggle('dark', wasDark);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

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

/** `fill` laid over the opaque `under`; dark `bg-tint` is translucent, so the banner reads against the panel through it. */
function over(fill: string, under: string): string {
  const top = parse(fill);
  const base = parse(under);
  return `color(srgb ${top.c.map((v, i) => v * top.a + base.c[i] * (1 - top.a)).join(' ')})`;
}

/** Every variant × layout: title and body read at 4.5:1 on the banner's fill, in both themes. */
export const EveryVariantReadsInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const keys = LAYOUTS.flatMap((layout) => VARIANTS.map((variant) => `${layout}-${variant}`));
    const ratios = () => {
      const under = getComputedStyle(canvas.getByTestId('panel')).backgroundColor;
      return Object.fromEntries(
        keys.map((key) => {
          const banner = canvas.getByTestId(key);
          const fill = over(getComputedStyle(banner).backgroundColor, under);
          const variant = key.split('-')[1];
          const title = within(banner).getByText(`${variant} title`);
          const body = within(banner).getByText(`${variant} body`);
          return [
            key,
            contrast(getComputedStyle(title).color, fill) >= 4.5 && contrast(getComputedStyle(body).color, fill) >= 4.5,
          ];
        }),
      );
    };
    const all = Object.fromEntries(keys.map((key) => [key, true]));
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
  },
};
