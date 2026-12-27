import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { focusSettled } from '../../../.storybook/focus.js';
import '../../main.css';
import { useUnsavedWork } from '../../unsaved-work.js';
import * as Dialog from '../dialog.js';
import { Field, Input } from '../ui/index.js';
import { WindowRoot } from './WindowRoot.js';

function NameField() {
  const [name, setName] = useState('');
  useUnsavedWork(name !== '', true);
  return (
    <Field label="Name">
      <Input type="text" value={name} onChange={(event) => setName(event.target.value)} />
    </Field>
  );
}

function Window({ onClose, ...props }: ComponentProps<typeof WindowRoot>) {
  const [open, setOpen] = useState(props.open);
  return (
    <WindowRoot
      {...props}
      open={open}
      onClose={() => {
        onClose();
        setOpen(false);
      }}
    />
  );
}

/** A window people type in, with one field. Real keys and mouse: `WindowLeaveGuard.stories.tsx`. */
const meta = {
  component: WindowRoot,
  args: {
    open: true,
    onAsk: fn(),
    onClose: fn(),
    onClosed: fn(),
    children: (
      <Dialog.Content size="sm">
        <Dialog.Header title="New item" />
        <Dialog.Body>
          <NameField />
        </Dialog.Body>
      </Dialog.Content>
    ),
  },
  render: (args) => <Window {...args} />,
} satisfies Meta<typeof WindowRoot>;

export default meta;
type Story = StoryObj<typeof meta>;

const body = within(document.body);
const findName = async () => {
  const name = await body.findByRole('textbox', { name: 'Name' });
  await focusSettled();
  return name;
};
const findQuestion = () => body.findByRole('dialog', { name: 'Leave without saving?' });

export const AsksWhileItHoldsText: Story = {
  play: async ({ args }) => {
    const name = await findName();
    await userEvent.type(name, 'Bread');
    await userEvent.keyboard('{Escape}');
    const question = await findQuestion();
    await expect(args.onAsk).toHaveBeenCalledTimes(1);
    await userEvent.click(within(question).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(question).not.toBeInTheDocument());
    await waitFor(() => expect(name).toHaveFocus());
    await expect(name).toHaveValue('Bread');
    await expect(args.onClose).not.toHaveBeenCalled();

    await userEvent.click(body.getByRole('button', { name: 'Close' }));
    await userEvent.click(within(await findQuestion()).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
    await expect(args.onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(args.onClosed).toHaveBeenCalledTimes(1));
  },
};

export const ClosesAtOnceWithoutText: Story = {
  play: async ({ args }) => {
    const name = await findName();
    await userEvent.type(name, 'a{Backspace}{Escape}');
    await waitFor(() => expect(name).not.toBeInTheDocument());
    await expect(args.onClose).toHaveBeenCalledTimes(1);
    await expect(args.onAsk).not.toHaveBeenCalled();
  },
};

/** What it sent has no answer yet: it neither closes nor asks. */
export const StaysOpenWhilePending: Story = {
  args: { pending: true },
  play: async ({ args }) => {
    const name = await findName();
    await userEvent.type(name, 'Bread{Escape}');
    await userEvent.click(body.getByRole('button', { name: 'Close' }));
    await focusSettled();
    await expect(name).toBeVisible();
    await expect(name).toHaveValue('Bread');
    await expect(args.onAsk).not.toHaveBeenCalled();
    await expect(args.onClose).not.toHaveBeenCalled();
  },
};
