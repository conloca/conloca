import { Combobox, DialogContent, DialogRoot, DialogTitle } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, spyOn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';

const options = [
  { value: 'heart', label: 'Heart' },
  { value: 'star-filled', label: 'Star' },
  { value: 'sun', label: 'Sun' },
];

function Example({
  onValueChange,
  initial = null,
}: {
  onValueChange: (value: string | null) => void;
  initial?: string | null;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <div className="w-64">
      <Combobox
        options={options}
        value={value}
        onValueChange={(next) => {
          setValue(next);
          onValueChange(next);
        }}
        placeholder="Icon"
        aria-label="Icon"
      />
    </div>
  );
}

const meta = {
  title: 'UI/Combobox',
  args: { onValueChange: fn() },
  render: (args) => <Example {...args} />,
  decorators: [(Story) => <div className="p-12 bg-page">{Story()}</div>],
} satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Basic: Story = {};

/** Typing filters the list, ArrowDown highlights the match and Enter picks it; a miss says "No matches". */
export const FiltersAndPicksByKeyboard: Story = {
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Icon' });
    await userEvent.click(input);
    await userEvent.keyboard('he');
    const list = await within(document.body).findByRole('listbox');
    await waitFor(() => expect(within(list).getAllByRole('option')).toHaveLength(1));
    await userEvent.keyboard('{ArrowDown}');
    const heart = within(list).getByRole('option', { name: 'Heart' });
    await waitFor(() => expect(heart).toHaveAttribute('data-highlighted'));
    await expect(getComputedStyle(heart).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(args.onValueChange).toHaveBeenCalledWith('heart'));
    await expect(input).toHaveValue('Heart');

    await userEvent.clear(input);
    await userEvent.keyboard('zzz');
    await expect(await within(document.body).findByText('No matches')).toBeVisible();
  },
};

/** A key pressed right after a pick reopens the list still moves the highlight, however late the browser draws. */
export const ReopenedListTakesKeysBeforeItIsDrawn: Story = {
  args: { initial: 'heart' },
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Icon' });
    const page = within(document.body);
    await userEvent.click(input);
    const star = await page.findByRole('option', { name: 'Star' });
    const held: FrameRequestCallback[] = [];
    const frames = spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => held.push(callback));
    try {
      await userEvent.click(star);
      await userEvent.click(input);
      const sun = await page.findByRole('option', { name: 'Sun' });
      await userEvent.keyboard('{ArrowDown}');
      await waitFor(() => expect(sun).toHaveAttribute('data-highlighted'));
      await userEvent.keyboard('{Enter}');
      await expect(args.onValueChange).toHaveBeenLastCalledWith('sun');
    } finally {
      frames.mockRestore();
      for (const callback of held) requestAnimationFrame(callback);
    }
  },
};

/** Erasing the text and pressing Escape keeps the chosen value: only a pick changes it. */
export const ErasingTheTextKeepsTheValue: Story = {
  args: { initial: 'sun' },
  play: async ({ canvasElement, args }) => {
    const input = within(canvasElement).getByRole('combobox', { name: 'Icon' });
    await expect(input).toHaveValue('Sun');
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(canvasElement);
    await waitFor(() => expect(input).toHaveValue('Sun'));
    await expect(args.onValueChange).not.toHaveBeenCalled();
  },
};

export const EscapeClosesTheListThenTheDialog: Story = {
  args: { initial: 'sun' },
  render: (args) => (
    <DialogRoot defaultOpen>
      <DialogContent>
        <DialogTitle>Choose an icon</DialogTitle>
        <Example {...args} />
      </DialogContent>
    </DialogRoot>
  ),
  play: async ({ args }) => {
    const page = within(document.body);
    const input = await page.findByRole('combobox', { name: 'Icon' });
    await userEvent.click(input);
    await page.findByRole('listbox');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('listbox')).toBeNull());
    await expect(input).toHaveFocus();
    await expect(input).toHaveValue('Sun');
    await userEvent.keyboard('{Escape}', { delay: 250 });
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(args.onValueChange).not.toHaveBeenCalled();
  },
};

/** The search matches an option's value as well as its label. */
export const SearchesTheValueToo: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('combobox', { name: 'Icon' }));
    await userEvent.keyboard('filled');
    const list = await within(document.body).findByRole('listbox');
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Star']),
    );
  },
};
