import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { Button, Field, Input } from './index.js';

/** A slug field that says it is taken only once Save is pressed. */
function SlugForm() {
  const [error, setError] = useState<string>();
  return (
    <form
      className="flex w-80 flex-col gap-3 p-6 bg-panel"
      onSubmit={(event) => {
        event.preventDefault();
        setError('That slug is already taken.');
      }}
    >
      <Field label="Slug" help="Lowercase letters and dashes." error={error}>
        <Input defaultValue="pricing" />
      </Field>
      <Button type="submit">Save</Button>
    </form>
  );
}

const meta = { title: 'UI/Field', render: () => <SlugForm /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** An error that appears after submit is an alert, and the field points at it and reads invalid. */
export const ErrorAppearingAfterSubmitIsAnnounced: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('alert')).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Save' }));
    const alert = canvas.getByRole('alert');
    await expect(alert).toHaveTextContent('That slug is already taken.');
    const input = canvas.getByLabelText('Slug');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toHaveAccessibleDescription('Lowercase letters and dashes. That slug is already taken.');
  },
};
