import { type ButtonSize, type ButtonVariant, Check01Icon, Plus01Icon } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { expectMinimumTargets, largeText, smallViewport } from '../../../.storybook/reachable.js';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { Button, buttonClasses, IconButton, Spinner, Tooltip } from './index.js';

const variants: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger', 'link'];
const sizes: ButtonSize[] = ['md', 'sm'];

/** Every variant at every size, enabled and disabled, on a panel. */
function AllButtons() {
  return (
    <div data-testid="panel" className="flex flex-col gap-3 p-6 bg-panel">
      {variants.map((variant) =>
        sizes.map((size) => (
          <div key={`${variant}-${size}`} className="flex items-center gap-3">
            <Button data-testid={`${variant}-${size}`} variant={variant} size={size}>
              {variant} {size}
            </Button>
            <Button variant={variant} size={size} disabled>
              {variant} {size} disabled
            </Button>
          </div>
        )),
      )}
    </div>
  );
}

const meta = {
  title: 'UI/Button',
  render: () => <AllButtons />,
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

/** Each enabled button's text reads at 4.5:1 on its own fill, or on the panel where it has none, in both themes. */
export const EnabledVariantsReadInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const get = (id: string) => within(canvasElement).getByTestId(id);
    /** The enabled buttons whose text reads below 4.5:1 in the current theme. */
    const unreadable = () => {
      const panel = getComputedStyle(get('panel')).backgroundColor;
      return variants
        .flatMap((variant) => sizes.map((size) => `${variant}-${size}`))
        .filter((id) => {
          const style = getComputedStyle(get(id));
          const fill = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? panel : style.backgroundColor;
          return contrast(style.color, fill) < 4.5;
        });
    };
    // A theme flip runs each button's 110ms colour transition; read the colours once it settles.
    await waitFor(async () => {
      await expect(unreadable()).toEqual([]);
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(unreadable()).toEqual([]);
    });
  },
};

/** Tab lands on the first button and draws the focus role, not the browser's blue. */
export const TabShowsTheFocusRole: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    const first = within(canvasElement).getByTestId('primary-md');
    await expect(first).toHaveFocus();
    const probe = document.createElement('div');
    probe.style.color = 'var(--conloca-ds-role-focus)';
    document.body.appendChild(probe);
    const focus = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(first);
    await expect({ width: style.outlineWidth, colour: style.outlineColor }).toEqual({ width: '2px', colour: focus });
  },
};

/** `buttonClasses` on a link hovers like the button: the hover fill applies to an `<a>`, which is never `:enabled`. */
export const LinkStyledAsAButtonHovers: Story = {
  // A real pointer: only the browser runner can hover for CSS.
  tags: ['!dev', '!autodocs'],
  render: () => (
    <div className="p-6 bg-panel">
      <a href="#hover" className={buttonClasses({ variant: 'secondary' })}>
        Back
      </a>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('link', { name: 'Back' });
    // Read the end state of the 110ms colour transition at once.
    link.style.transition = 'none';
    const resting = getComputedStyle(link).backgroundColor;
    // Dynamic: `vitest/browser` exists only in the browser test runner, not in a plain Storybook build.
    const { userEvent: real } = await import('vitest/browser');
    await real.hover(link);
    await expect(link.matches(':hover')).toBe(true);
    await expect(getComputedStyle(link).backgroundColor).not.toBe(resting);
    await real.unhover(link, { position: { x: 0, y: 0 } });
  },
};

/** An `aria-disabled` button (kept focusable for its tooltip) does not light up on hover, like a `disabled` one. */
export const AriaDisabledDoesNotHover: Story = {
  tags: ['!dev', '!autodocs'],
  render: () => (
    <div className="p-6 bg-panel">
      <Button variant="secondary" aria-disabled="true">
        Preview
      </Button>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByRole('button', { name: 'Preview' });
    button.style.transition = 'none';
    const resting = getComputedStyle(button).backgroundColor;
    // Dynamic: `vitest/browser` exists only in the browser test runner.
    const { userEvent: real } = await import('vitest/browser');
    await real.hover(button);
    await expect(button.matches(':hover')).toBe(true);
    await expect(getComputedStyle(button).backgroundColor).toBe(resting);
    await real.unhover(button, { position: { x: 0, y: 0 } });
  },
};

/** A focusable-disabled primary or danger (`aria-disabled`) takes the same disabled fill as a `disabled` one. */
export const AriaDisabledTakesTheDisabledFill: Story = {
  render: () => (
    <div className="flex gap-3 p-6 bg-panel">
      {(['primary', 'danger'] as const).map((variant) => (
        <div key={variant} className="flex gap-3">
          <Button variant={variant} disabled>
            {variant} disabled
          </Button>
          <Button variant={variant} aria-disabled="true">
            {variant} aria-disabled
          </Button>
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const fills = (['primary', 'danger'] as const).map((variant) => [
      getComputedStyle(canvas.getByRole('button', { name: `${variant} disabled` })).backgroundColor,
      getComputedStyle(canvas.getByRole('button', { name: `${variant} aria-disabled` })).backgroundColor,
    ]);
    await expect(fills.map(([disabled]) => disabled)).toEqual(fills.map(([, ariaDisabled]) => ariaDisabled));
  },
};

/**
 * A focusable-disabled ghost or link (`aria-disabled`, e.g. busy) takes the same disabled text as a `disabled` one; an
 * enabled one that would stay focusable when disabled (`focusableWhenDisabled`) keeps its own text.
 */
export const AriaDisabledTakesTheDisabledText: Story = {
  render: () => (
    <div className="flex gap-3 p-6 bg-panel">
      {(['ghost', 'link'] as const).map((variant) => (
        <div key={variant} className="flex gap-3">
          <Button variant={variant} disabled>
            {variant} disabled
          </Button>
          <Button variant={variant} aria-disabled="true">
            {variant} aria-disabled
          </Button>
          <Button variant={variant} focusableWhenDisabled>
            {variant} enabled
          </Button>
        </div>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const colorOf = (name: string) => getComputedStyle(canvas.getByRole('button', { name })).color;
    const colors = (['ghost', 'link'] as const).map((variant) => ({
      disabled: colorOf(`${variant} disabled`),
      ariaDisabled: colorOf(`${variant} aria-disabled`),
      enabled: colorOf(`${variant} enabled`),
    }));
    await expect(colors.map((color) => color.ariaDisabled)).toEqual(colors.map((color) => color.disabled));
    await expect(colors.map((color) => color.enabled === color.disabled)).toEqual([false, false]);
  },
};

/** What a button paints on the panel: its text, its fill (the panel's where it has none) and their contrasts. */
function paint(button: HTMLElement, panel: string) {
  const style = getComputedStyle(button);
  const fill = style.backgroundColor === 'rgba(0, 0, 0, 0)' ? panel : style.backgroundColor;
  return { text: style.color, fill, label: contrast(style.color, fill), edge: contrast(fill, panel) };
}

/** Every variant enabled, `disabled` and `aria-disabled`, and a disabled ghost carrying its caller's own colour. */
function DisabledButtons() {
  return (
    <div data-testid="panel" className="flex flex-col gap-3 p-6 bg-panel">
      {variants.map((variant) => (
        <div key={variant} className="flex items-center gap-3">
          <Button data-testid={`${variant}-enabled`} variant={variant}>
            {variant}
          </Button>
          <Button data-testid={`${variant}-disabled`} variant={variant} disabled>
            {variant}
          </Button>
          <Button data-testid={`${variant}-aria-disabled`} variant={variant} aria-disabled="true">
            {variant}
          </Button>
        </div>
      ))}
      <Button data-testid="coloured-disabled" variant="ghost" disabled className="text-red-04 dark:text-red-08">
        Leave workspace
      </Button>
    </div>
  );
}

/**
 * Every disabled and `aria-disabled` button looks off in both themes: its paint differs from the enabled one, its label
 * reads below the enabled label and below 4.5:1 yet stays legible (3:1 on a fill, the disabled role's 2.4:1 on the
 * panel), and a filled variant drops its solid block for a fill within 1.6:1 of the panel. A caller's text colour
 * gives way to the disabled one.
 */
export const DisabledLooksDisabledInBothThemes: Story = {
  render: () => <DisabledButtons />,
  play: async ({ canvasElement }) => {
    const get = (id: string) => within(canvasElement).getByTestId(id);
    /** Each disabled button that still looks enabled, unreadable or off its role, with why. */
    const problems = () => {
      const panel = getComputedStyle(get('panel')).backgroundColor;
      const found = variants.flatMap((variant) => {
        const enabled = paint(get(`${variant}-enabled`), panel);
        return (['disabled', 'aria-disabled'] as const).flatMap((state) => {
          const off = paint(get(`${variant}-${state}`), panel);
          const filled = off.fill !== panel;
          const id = `${variant}-${state}`;
          return [
            off.text === enabled.text && off.fill === enabled.fill && `${id} paints as enabled`,
            off.label >= Math.min(enabled.label, 4.5) && `${id} label not muted (${off.label.toFixed(2)}:1)`,
            off.label < (filled ? 3 : 2.4) && `${id} label unreadable (${off.label.toFixed(2)}:1)`,
            filled && off.edge >= 1.6 && `${id} solid fill (${off.edge.toFixed(2)}:1 on the panel)`,
          ].filter((problem): problem is string => typeof problem === 'string');
        });
      });
      const coloured = getComputedStyle(get('coloured-disabled')).color;
      if (coloured !== getComputedStyle(get('ghost-disabled')).color) found.push(`caller colour kept: ${coloured}`);
      return found;
    };
    // A theme flip runs each button's 110ms colour transition; read the colours once it settles.
    await waitFor(async () => {
      await expect(problems().join('; ')).toBe('');
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(problems().join('; ')).toBe('');
    });
  },
};

/** Tab reaches every `aria-disabled` variant (kept focusable for its tooltip) and draws the focus role on it. */
export const AriaDisabledShowsTheFocusRing: Story = {
  render: () => (
    <div className="flex gap-3 p-6 bg-panel">
      {variants.map((variant) => (
        <Button key={variant} variant={variant} aria-disabled="true">
          {variant}
        </Button>
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const buttons = within(canvasElement).getAllByRole('button');
    /** Tabs through every button from the top, reading the outline each one draws while it holds focus. */
    const ringsByTab = async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const rings = [];
      for (const button of buttons) {
        // oxlint-disable-next-line no-await-in-loop -- each Tab moves on from the button the last one focused.
        await userEvent.tab();
        button.style.transition = 'none';
        const style = getComputedStyle(button);
        rings.push({
          focused: document.activeElement === button,
          style: style.outlineStyle,
          width: style.outlineWidth,
          colour: style.outlineColor,
        });
      }
      return rings;
    };
    const probe = document.createElement('div');
    probe.style.color = 'var(--conloca-ds-role-focus)';
    document.body.appendChild(probe);
    const expected = () =>
      buttons.map(() => ({ focused: true, style: 'solid', width: '2px', colour: getComputedStyle(probe).color }));
    try {
      await expect(await ringsByTab()).toEqual(expected());
      document.documentElement.classList.add('dark');
      await expect(await ringsByTab()).toEqual(expected());
    } finally {
      probe.remove();
    }
  },
};

/** A save button and a plain inline label that turn busy on click, each swapping its check for a decorative spinner. */
function SaveButton() {
  const [busy, setBusy] = useState(false);
  const icon = busy ? <Spinner decorative /> : <Check01Icon aria-hidden="true" className="h-4 w-4" />;
  return (
    <div className="flex flex-col items-start gap-3">
      <Button data-testid="save" aria-busy={busy} onClick={() => setBusy(true)}>
        {icon}
        Save
      </Button>
      {/* Outside a Button, whose `[&_svg]` size would hide the spinner's own size classes. */}
      <span data-testid="inline" className="inline-flex items-center gap-1">
        {icon}
        Saved
      </span>
    </div>
  );
}

const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The spinner stays in layout through its delay and its own box matches the 16 px icon it replaces, so neither the
 * button nor a plain inline container changes width when it turns busy.
 */
export const BusyButtonKeepsItsWidth: Story = {
  render: () => <SaveButton />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const button = canvas.getByTestId('save');
    const inline = canvas.getByTestId('inline');
    const measure = () => [button.getBoundingClientRect().width, inline.getBoundingClientRect().width];
    const idle = measure();
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    const widths = [measure()];
    await after(200);
    widths.push(measure());
    await after(200);
    widths.push(measure());
    await expect(widths).toEqual([idle, idle, idle]);
  },
};

/** The box of `element`'s text, from a range over its contents. */
const textBox = (element: HTMLElement) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect();
};

/** At the default text size each size keeps its pixel font size and height. */
export const KeepsItsPixelSizesAtDefaultText: Story = {
  play: async ({ canvasElement }) => {
    const size = (id: string) => {
      const button = within(canvasElement).getByTestId(id);
      return [getComputedStyle(button).fontSize, button.getBoundingClientRect().height];
    };
    await expect([size('primary-md'), size('primary-sm')]).toEqual([
      ['14px', 34],
      ['12px', 28],
    ]);
  },
};

/** At 200 % text on a phone the label doubles and stays inside its button. */
export const LabelGrowsWithTheTextSize: Story = {
  ...smallViewport('phone320'),
  beforeEach: () => largeText(),
  play: async ({ canvasElement }) => {
    const button = within(canvasElement).getByTestId('primary-md');
    await expect(getComputedStyle(button).fontSize).toBe('28px');
    const box = button.getBoundingClientRect();
    const label = textBox(button);
    await expect([
      label.left >= box.left,
      label.right <= box.right,
      label.top >= box.top,
      label.bottom <= box.bottom,
    ]).toEqual([true, true, true, true]);
  },
};

/** On a 390 phone every button, the text-sized link variant included, is a target of at least 24×24 px. */
export const LinkTargetMeetsMinimum: Story = {
  ...smallViewport('phone390'),
  play: async ({ canvasElement }) => {
    await expectMinimumTargets(canvasElement);
  },
};
export const LinkTargetMeetsMinimumAt320: Story = { ...LinkTargetMeetsMinimum, ...smallViewport('phone320') };

/**
 * Every off button shows the not-allowed cursor: `disabled`, `aria-disabled`, and one kept focusable for its tooltip
 * (`focusableWhenDisabled`, which Base UI marks `aria-disabled`), bare or inside a tooltip, as text or an icon.
 */
export const DisabledButtonsShowTheNotAllowedCursor: Story = {
  tags: ['!dev', '!autodocs'],
  render: () => (
    <div className="flex flex-wrap gap-3 p-6 bg-panel">
      {variants.map((variant) => (
        <div key={variant} className="flex gap-3">
          <Button variant={variant} disabled>
            {variant} disabled
          </Button>
          <Button variant={variant} aria-disabled="true">
            {variant} aria-disabled
          </Button>
          <Tooltip content="Create a collection first">
            <Button variant={variant} disabled focusableWhenDisabled>
              {variant} focusable
            </Button>
          </Tooltip>
        </div>
      ))}
      <IconButton icon={Plus01Icon} label="icon disabled" disabled />
      <IconButton icon={Plus01Icon} label="icon focusable" disabled focusableWhenDisabled />
      <Button>enabled</Button>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const buttons = within(canvasElement).getAllByRole('button');
    const cursors = Object.fromEntries(
      buttons.map((button) => [
        button.getAttribute('aria-label') ?? button.textContent,
        getComputedStyle(button).cursor,
      ]),
    );
    const { enabled, ...off } = cursors;
    await expect(enabled).toBe('pointer');
    await expect(off).toEqual(Object.fromEntries(Object.keys(off).map((name) => [name, 'not-allowed'])));
  },
};
