import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { Input, Repeater } from './index.js';

/** Uncontrolled inputs, so a row that took its neighbour's key would show its neighbour's text. */
function Links() {
  const [keys, setKeys] = useState(['a', 'b', 'c']);
  return (
    <div className="w-96 p-6 bg-panel">
      <Repeater
        items={keys}
        renderItem={(key) => <Input aria-label={`Link ${key}`} defaultValue={key} />}
        onAdd={() => setKeys([...keys, `n${keys.length}`])}
        onRemove={(index) => setKeys(keys.filter((_, i) => i !== index))}
      />
    </div>
  );
}

const meta = { title: 'UI/Repeater', render: () => <Links /> } satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Removing the middle row leaves the others' typed text in place and moves focus to the next row's Remove; each Remove
 * names its position; removing the last row focuses Add.
 */
export const RemovingAMiddleRowKeepsTheOthers: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.type(canvas.getByLabelText('Link c'), '-typed');
    await userEvent.click(canvas.getByRole('button', { name: 'Remove item 2' }));
    const [first, second, ...rest] = canvas.getAllByRole('textbox');
    await expect(rest).toHaveLength(0);
    await expect(first).toHaveValue('a');
    await expect(second).toHaveValue('c-typed');
    await expect(canvas.getByRole('button', { name: 'Remove item 2' })).toHaveFocus();
    await userEvent.click(canvas.getByRole('button', { name: 'Remove item 2' }));
    await expect(canvas.getByRole('button', { name: 'Add item' })).toHaveFocus();
    await userEvent.click(canvas.getByRole('button', { name: 'Add item' }));
    await expect(canvas.getAllByRole('textbox')).toHaveLength(2);
  },
};

/** A row whose removal the caller declines; typing re-renders the list. */
function Locked() {
  const [text, setText] = useState('a');
  return (
    <Repeater
      items={['a']}
      renderItem={() => <Input aria-label="Link" value={text} onChange={(e) => setText(e.target.value)} />}
      onAdd={() => {}}
      onRemove={() => {}}
    />
  );
}

/** A declined removal leaves no pending focus: typing afterwards keeps focus in the field. */
export const DeclinedRemovalDoesNotMoveFocusLater: Story = {
  render: () => <Locked />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Remove item 1' }));
    const field = canvas.getByRole('textbox', { name: 'Link' });
    await userEvent.type(field, 'b');
    await expect(field).toHaveFocus();
    await expect(field).toHaveValue('ab');
  },
};

/** Removal declined, then the list shrinks for another reason (a teammate's edit) while focus is elsewhere. */
function Shared() {
  const [keys, setKeys] = useState(['a', 'b']);
  return (
    <>
      <button type="button" onClick={() => setKeys(['a'])}>
        Teammate removes b
      </button>
      <Repeater items={keys} renderItem={(key) => key} onAdd={() => {}} onRemove={() => {}} />
    </>
  );
}

/** A declined Remove never steals focus on a later shrink it did not cause. */
export const LaterShrinkAfterADeclinedRemovalKeepsFocus: Story = {
  render: () => <Shared />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Remove item 1' }));
    const elsewhere = canvas.getByRole('button', { name: 'Teammate removes b' });
    await userEvent.click(elsewhere);
    await expect(elsewhere).toHaveFocus();
  },
};
