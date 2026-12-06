import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { CopyField } from './index.js';

const VALUE = 'bunx @conloca/cli connect';
const written: string[] = [];

/** Stubs the clipboard, which the runner's browser has no permission for, to take or refuse the text. */
function stubClipboard(refuse: boolean) {
  return () => {
    written.length = 0;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (refuse) throw new DOMException('Write permission denied.', 'NotAllowedError');
          written.push(text);
        },
      },
    });
    return () => {
      Reflect.deleteProperty(navigator, 'clipboard');
    };
  };
}

const meta = {
  title: 'UI/CopyField',
  component: CopyField,
  args: { value: VALUE, label: 'Setup line' },
  render: (args) => (
    <div className="w-96 p-6 bg-panel">
      <CopyField {...args} />
    </div>
  ),
} satisfies Meta<typeof CopyField>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The clipboard takes the text: the button says "Copied" for two seconds, then "Copy" again. */
export const SaysCopiedForTwoSeconds: Story = {
  beforeEach: stubClipboard(false),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('textbox', { name: 'Setup line' })).toHaveValue(VALUE);
    const started = Date.now();
    await userEvent.click(canvas.getByRole('button', { name: 'Copy' }));
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible();
    await expect(written).toEqual([VALUE]);
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Copy' })).toBeVisible(), { timeout: 3000 });
    await expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
  },
};

/** The clipboard refuses: the button never says "Copied", the text is selected and the field says so. */
export const CopyFieldNeverSaysCopiedWhenTheClipboardRefuses: Story = {
  beforeEach: stubClipboard(true),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole('textbox', { name: 'Setup line' });
    await userEvent.click(canvas.getByRole('button', { name: 'Copy' }));
    await expect(await canvas.findByText('Copy failed. The text is selected.')).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'Copied' })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(input).toHaveFocus();
    if (!(input instanceof HTMLInputElement)) throw new Error('the field is not an input');
    await expect(input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0)).toBe(VALUE);
  },
};

/** A multi-line value (a prompt, JSON) keeps its line breaks in the text selected after a refusal. */
export const MultiLineTextKeepsItsLines: Story = {
  args: { value: 'line one\n{\n  "a": 1\n}', label: 'Prompt' },
  beforeEach: stubClipboard(true),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy' }));
    await canvas.findByText('Copy failed. The text is selected.');
    const field = canvas.getByRole('textbox', { name: 'Prompt' });
    if (!(field instanceof HTMLTextAreaElement)) throw new Error('a multi-line value needs a textarea');
    await expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe('line one\n{\n  "a": 1\n}');
  },
};

/** A refused copy describes that value only: a new value takes the failure message away. */
export const NewValueClearsTheFailure: Story = {
  beforeEach: stubClipboard(true),
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return (
      <div className="w-96 p-6 bg-panel">
        <CopyField {...args} value={value} />
        <button type="button" onClick={() => setValue('bunx @conloca/cli doctor')}>
          Next
        </button>
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Copy' }));
    await canvas.findByText('Copy failed. The text is selected.');
    await userEvent.click(canvas.getByRole('button', { name: 'Next' }));
    await expect(canvas.queryByText('Copy failed. The text is selected.')).toBeNull();
  },
};
