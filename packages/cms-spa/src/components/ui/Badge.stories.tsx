import { CornerCount, DotsHorizontalIcon } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { layoutViewport } from '../../../.storybook/layout-shift.js';
import '../../main.css';
import { contrast, over } from '../editor/wcag-contrast.js';
import { Avatar, Badge, Button, Count, IconButton, StatusDot } from './index.js';

const TONES = ['neutral', 'accent', 'warning', 'danger', 'success'] as const;

/** Each badge tone, a count on the panel and one inside a primary button, and a status dot beside its label. */
function Badges() {
  return (
    <div data-testid="panel" className="flex flex-col items-start gap-3 p-6 bg-panel">
      <div className="flex gap-2">
        {TONES.map((tone) => (
          <Badge key={tone} tone={tone}>
            <span data-testid={`badge-${tone}`}>{tone}</span>
          </Badge>
        ))}
      </div>
      <Count value={12} label="12 pages need review" />
      <Button>
        Push <Count value={3} inverted />
      </Button>
      <span className="inline-flex items-center gap-2 text-sm text-foreground">
        <StatusDot tone="success" /> Published
      </span>
    </div>
  );
}

const meta = {
  title: 'UI/Badge',
  render: () => <Badges />,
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

/** Text against the badge or count it sits in, over the panel. */
function ratio(text: Element, panel: Element) {
  const fill = text.closest('[data-slot="badge"], [data-slot="count"]') ?? text;
  const under = getComputedStyle(panel).backgroundColor;
  return contrast(getComputedStyle(text).color, over(getComputedStyle(fill).backgroundColor, under));
}

/** Every badge tone and both counts read at 4.5:1 on their fill, in both themes. */
export const EveryToneReadsInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByTestId('panel');
    const ratios = () =>
      Object.fromEntries([
        ...TONES.map((tone) => [tone, ratio(canvas.getByTestId(`badge-${tone}`), panel) >= 4.5]),
        ['count', ratio(canvas.getByText('12'), panel) >= 4.5],
        ['inverted', ratio(canvas.getByText('3'), panel) >= 4.5],
      ]);
    const all = Object.fromEntries([...TONES, 'count', 'inverted'].map((key) => [key, true]));
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(ratios()).toEqual(all);
    });
  },
};

/** A toolbar's last icon button with a corner count, then the avatar beside it, for one count and for a capped one. */
function CornerCounts() {
  return (
    <div className="flex flex-col items-end gap-3 p-6 bg-panel">
      {[1, 12].map((value) => (
        <div key={value} data-testid={`row-${value}`} className="flex items-center gap-1.5">
          <CornerCount value={value}>
            <IconButton icon={DotsHorizontalIcon} label={`More (${value})`} />
          </CornerCount>
          <Avatar name="Maria Lopez" />
        </div>
      ))}
    </div>
  );
}

/** In one row, the pill starts past the icon's glyph, ends before the avatar, and inside the room its wrapper reserves. */
async function rowCountClears(row: HTMLElement) {
  const wrapper = row.querySelector<HTMLElement>('[data-slot="corner-count"]');
  const pill = row.querySelector('[data-slot="count"]')?.getBoundingClientRect();
  const svg = row.querySelector('button svg')?.getBoundingClientRect();
  const avatar = within(row).getByLabelText('Maria Lopez').getBoundingClientRect();
  if (!wrapper || !pill || !svg) throw new Error(`${row.dataset.testid} is missing its count, icon or wrapper`);
  const room = wrapper.getBoundingClientRect().right + Number.parseFloat(getComputedStyle(wrapper).marginInlineEnd);
  await expect(pill.width).toBeGreaterThan(0);
  await expect(pill.left).toBeGreaterThanOrEqual(svg.right);
  await expect(pill.right).toBeLessThanOrEqual(avatar.left);
  await expect(room).toBeGreaterThanOrEqual(pill.right);
}

/** A one-digit and a capped count each clear their glyph and neighbour. */
async function cornerCountClears(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  await rowCountClears(canvas.getByTestId('row-1'));
  await rowCountClears(canvas.getByTestId('row-12'));
  await expect(within(canvas.getByTestId('row-12')).getByText('9+')).toBeVisible();
}

export const CornerCountClearsItsGlyph: Story = {
  ...layoutViewport('phone390'),
  render: () => <CornerCounts />,
  play: ({ canvasElement }) => cornerCountClears(canvasElement),
};

export const CornerCountClearsItsGlyphAt1280: Story = {
  ...layoutViewport('desktop1280'),
  render: () => <CornerCounts />,
  play: ({ canvasElement }) => cornerCountClears(canvasElement),
};
