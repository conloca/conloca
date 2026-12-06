import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { LocaleSelector } from './LocaleSelector.js';

const meta = {
  title: 'Editor/LocaleSelector',
  component: LocaleSelector,
  args: { currentLocale: 'nl', availableLocales: ['en', 'nl', 'fr'], missingLocales: ['fr'], onChange: fn() },
  decorators: [(Story) => <div className="p-12 bg-page">{Story()}</div>],
} satisfies Meta<typeof LocaleSelector>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Basic: Story = {};

/** Open, the current locale carries the check icon and no primary fill; picking another reports it. */
export const CurrentLocaleIsCheckedNotFilled: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole('combobox', { name: 'Locale' }));
    const list = await within(document.body).findByRole('listbox');
    const current = within(list).getByRole('option', { name: 'nl' });
    await expect(current).toHaveAttribute('aria-selected', 'true');
    await expect(current.querySelector('svg')).not.toBeNull();
    await expect(current.className).not.toContain('bg-primary');
    await expect(within(list).getByRole('option', { name: 'en' }).querySelector('svg')).toBeNull();
    await userEvent.click(within(list).getByRole('option', { name: 'en' }));
    await waitFor(() => expect(args.onChange).toHaveBeenCalledWith('en'));
  },
};
