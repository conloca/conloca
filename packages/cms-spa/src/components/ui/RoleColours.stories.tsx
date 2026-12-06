import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';

/**
 * The editor's role colours: each utility flips through a `.dark` re-definition of its `--conloca-ds-role-*`
 * variable, never through a `dark:` variant. The story reads the computed colours in both themes and checks the
 * WCAG contrast of every pair the editor draws: 4.5:1 for text, 3:1 for a focus ring.
 */
function RoleColours() {
  return (
    <div className="flex flex-col gap-3 p-6 bg-page">
      <div data-testid="page" className="p-3 bg-page">
        <span data-testid="focus" className="inline-block p-2 ring-2 ring-offset-2 ring-focus">
          Focus ring
        </span>
      </div>
      <div data-testid="panel" className="p-3 bg-panel border border-line">
        <span data-testid="panel-muted" className="text-muted">
          Muted text
        </span>{' '}
        <a data-testid="link" href="#role-colours" className="text-link">
          The role colour guide
        </a>
      </div>
      <div data-testid="overlay" className="p-3 bg-overlay">
        <span data-testid="overlay-muted" className="text-muted">
          Muted text
        </span>
        <span data-testid="overlay-focus" className="inline-block p-2 ring-2 ring-focus">
          Focus ring
        </span>
      </div>
      <button data-testid="primary" type="button" className="px-3 py-1.5 rounded bg-primary text-on-primary">
        Primary
      </button>
      <div data-testid="tint" className="p-3 bg-tint text-foreground">
        Tinted info
      </div>
      <div data-testid="white" className="p-3 bg-white">
        <span data-testid="grey-05" className="text-grey-05">
          grey-05
        </span>
      </div>
      <div className="p-3 bg-subtle">Subtle</div>
      <div className="p-3 bg-hover">Hover</div>
      <div className="p-3 bg-selected">Selected</div>
      <div data-testid="danger-subtle" className="p-3 bg-danger-subtle">
        <span data-testid="danger" className="text-danger">
          Danger
        </span>
      </div>
      <div data-testid="warning-subtle" className="p-3 bg-warning-subtle">
        <span data-testid="warning" className="text-warning">
          Warning
        </span>
      </div>
      <div data-testid="success-subtle" className="p-3 bg-success-subtle">
        <span data-testid="success" className="text-success">
          Success
        </span>
      </div>
      <button data-testid="danger-fill" type="button" className="px-3 py-1.5 rounded bg-danger text-on-primary">
        Delete
      </button>
      <div className="p-3 bg-panel">
        <span data-testid="panel-danger" className="text-danger">
          Danger on panel
        </span>
        <input data-testid="placeholder" className="placeholder-muted bg-panel" placeholder="Placeholder" />
      </div>
      <span data-testid="outline-focus" className="inline-block p-2 outline-2 outline-focus">
        Focus outline
      </span>
      <span className="p-3 bg-pressed text-disabled bg-disabled shadow-floating font-mono-eyebrow">Pressed</span>
      <span className="p-3 outline outline-danger outline-warning outline-success outline-line">Outlines</span>
      <span className="p-3 outline outline-primary outline-hover-edge">Outlines</span>
    </div>
  );
}

/** The colour of the ring `ring-2` draws. */
function ringColour(el: HTMLElement): string {
  const shadow = getComputedStyle(el).boxShadow;
  // Tailwind pads the shadow list with transparent layers; with ring-offset the offset comes first, the ring last.
  const ring = (shadow.match(/rgba?\([^)]*\)/g) ?? []).findLast((colour) => !/,\s*0\)$/.test(colour));
  if (!ring) throw new Error(`no ring drawn: ${shadow}`);
  return ring;
}

const ink = (el: HTMLElement) => getComputedStyle(el).color;
const fill = (el: HTMLElement) => getComputedStyle(el).backgroundColor;

/** Status text, the danger fill, danger on panels, the focus outline and placeholders, in the current theme. */
async function expectStatusRolesRead(get: (id: string) => HTMLElement, dark: boolean): Promise<void> {
  const pair = (text: string, surface: string) => contrast(ink(get(text)), fill(get(surface)));
  await expect(pair('danger', 'danger-subtle')).toBeGreaterThanOrEqual(dark ? 6.7 : 5.9);
  await expect(pair('warning', 'warning-subtle')).toBeGreaterThanOrEqual(dark ? 7.7 : 6.8);
  await expect(pair('success', 'success-subtle')).toBeGreaterThanOrEqual(dark ? 8.4 : 6.8);
  await expect(pair('panel-danger', 'panel')).toBeGreaterThanOrEqual(4.5);
  const danger = get('danger-fill');
  await expect(contrast(ink(danger), fill(danger))).toBeGreaterThanOrEqual(dark ? 9.2 : 6.1);
  const outline = getComputedStyle(get('outline-focus')).outlineColor;
  await expect(contrast(outline, fill(get('page')))).toBeGreaterThanOrEqual(3);
  await expect(contrast(outline, fill(get('overlay')))).toBeGreaterThanOrEqual(3);
  const placeholder = getComputedStyle(get('placeholder'), '::placeholder').color;
  await expect(contrast(placeholder, fill(get('panel')))).toBeGreaterThanOrEqual(4.5);
}

const meta = {
  title: 'UI/RoleColours',
  parameters: { layout: 'fullscreen' },
  render: () => <RoleColours />,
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

/** Every role pair reads in light and dark, and the primary fill is stone-800 / stone-100. */
export const ReadableInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const get = (id: string) => within(canvasElement).getByTestId(id);
    const page = get('page');
    const panel = get('panel');
    const overlay = get('overlay');
    const primary = get('primary');
    const link = get('link');

    await expect(fill(primary)).toBe('rgb(41, 37, 36)');
    await expect(contrast(ink(primary), fill(primary))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ink(link), fill(panel))).toBeGreaterThanOrEqual(4.5);
    await expect(getComputedStyle(link).textDecorationLine).toBe('underline');
    await expect(contrast(ink(get('panel-muted')), fill(panel))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ringColour(get('focus')), fill(page))).toBeGreaterThanOrEqual(3);
    await expect(contrast(ink(get('tint')), fill(get('tint')))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ink(get('grey-05')), fill(get('white')))).toBeGreaterThanOrEqual(4.5);
    await expectStatusRolesRead(get, false);

    document.documentElement.classList.add('dark');
    await expect(fill(primary)).toBe('rgb(245, 245, 244)');
    await expect(contrast(ink(primary), fill(primary))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ink(link), fill(page))).toBeGreaterThanOrEqual(4.5);
    await expect(getComputedStyle(link).textDecorationLine).toBe('underline');
    await expect(contrast(ink(get('panel-muted')), fill(panel))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ink(get('overlay-muted')), fill(overlay))).toBeGreaterThanOrEqual(4.5);
    await expect(contrast(ringColour(get('focus')), fill(page))).toBeGreaterThanOrEqual(3);
    await expect(contrast(ringColour(get('overlay-focus')), fill(overlay))).toBeGreaterThanOrEqual(3);
    await expectStatusRolesRead(get, true);
  },
};
