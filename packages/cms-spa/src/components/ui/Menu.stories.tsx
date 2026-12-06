import {
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { Button } from './index.js';

function Example() {
  const [wrap, setWrap] = useState(true);
  return (
    <MenuRoot>
      <MenuTrigger render={<Button variant="secondary">Actions</Button>} />
      <MenuContent>
        <MenuGroup>
          <MenuLabel>Page</MenuLabel>
          <MenuItem>Rename</MenuItem>
          <MenuItem>Duplicate</MenuItem>
          <MenuCheckboxItem checked={wrap} onCheckedChange={setWrap}>
            Wrap lines
          </MenuCheckboxItem>
        </MenuGroup>
        <MenuSeparator />
        <MenuItem danger>Delete</MenuItem>
      </MenuContent>
    </MenuRoot>
  );
}

const meta = {
  title: 'UI/Menu',
  render: () => <Example />,
  decorators: [(Story) => <div className="p-12 bg-page">{Story()}</div>],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Basic: Story = {};

/** Enter opens it, the arrows move the highlight, Escape closes and returns focus; a checked item shows the check icon. */
export const ArrowKeysEscapeAndCheckedItems: Story = {
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Actions' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const menu = await within(document.body).findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    await waitFor(() => expect(items[0]).toHaveAttribute('data-highlighted'));
    await waitFor(() => expect(items[0]).toHaveFocus());
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(items[1]).toHaveAttribute('data-highlighted'));
    const wrap = within(menu).getByRole('menuitemcheckbox', { name: 'Wrap lines' });
    await expect(wrap).toHaveAttribute('aria-checked', 'true');
    await expect(wrap.querySelector('svg')).not.toBeNull();
    // U+2713, the check glyph the menu used to draw as text.
    await expect(menu.textContent).not.toContain('\u2713');
    await expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toHaveClass('text-danger');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** 288 items in a 390x500 viewport: the menu stays on screen and scrolls, so the last one can be reached. */
export const LongMenuFitsAndScrolls: Story = {
  render: () => (
    <MenuRoot>
      <MenuTrigger render={<Button variant="secondary">Branches</Button>} />
      <MenuContent>
        {Array.from({ length: 288 }, (_, i) => `branch-${i + 1}`).map((name) => (
          <MenuItem key={name}>{name}</MenuItem>
        ))}
      </MenuContent>
    </MenuRoot>
  ),
  play: async ({ canvasElement }) => {
    // Only the browser test runner provides `vitest/browser`; a static import breaks the Storybook dev server.
    const { page } = await import('vitest/browser');
    const [width, height] = [window.innerWidth, window.innerHeight];
    await page.viewport(390, 500);
    try {
      await waitFor(() => expect(window.innerHeight).toBe(500));
      await userEvent.click(within(canvasElement).getByRole('button', { name: 'Branches' }));
      const menu = await within(document.body).findByRole('menu');
      await waitFor(() => expect(Math.round(menu.getBoundingClientRect().bottom)).toBeLessThanOrEqual(500));
      await expect(menu.getBoundingClientRect().top).toBeGreaterThanOrEqual(0);
      await expect(menu.scrollHeight).toBeGreaterThan(menu.clientHeight);
      const last = within(menu).getByRole('menuitem', { name: 'branch-288' });
      last.scrollIntoView();
      const box = last.getBoundingClientRect();
      await expect(box.top).toBeGreaterThanOrEqual(0);
      await expect(box.bottom).toBeLessThanOrEqual(500);
      await userEvent.keyboard('{Escape}');
    } finally {
      await page.viewport(width, height);
    }
  },
};

/** Opened from one button, the menu hangs under the element it is anchored to: 4px below, right edges lined up. */
export const AnchoredAwayFromItsTrigger: Story = {
  render: function Anchored() {
    const anchor = useRef<HTMLDivElement>(null);
    return (
      <div className="flex items-start justify-between gap-6">
        <MenuRoot>
          <MenuTrigger render={<Button variant="secondary">Options</Button>} />
          <MenuContent anchor={anchor} align="end">
            <MenuItem>Rename</MenuItem>
          </MenuContent>
        </MenuRoot>
        <div ref={anchor} data-testid="anchor" className="mt-16 h-10 w-40 bg-subtle" />
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button', { name: 'Options' }));
    const menu = await within(document.body).findByRole('menu');
    const anchor = within(canvasElement).getByTestId('anchor').getBoundingClientRect();
    await waitFor(() => expect(Math.round(menu.getBoundingClientRect().top - anchor.bottom)).toBe(4));
    await expect(Math.round(menu.getBoundingClientRect().right)).toBe(Math.round(anchor.right));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull());
  },
};
