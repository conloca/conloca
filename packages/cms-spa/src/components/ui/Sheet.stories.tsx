import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { page } from 'vitest/browser';
import '../../main.css';
import { CMSLayout } from '../CMSLayout.js';

// Kept out of the dev UI and docs, which have no vitest browser module.
const meta = {
  title: 'UI/Sheet',
  tags: ['!dev', '!autodocs'],
  render: () => (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Routes>
          <Route element={<CMSLayout />}>
            <Route index element={<p>Dashboard</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  ),
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/** On a phone the menu button opens the navigation as a 280px sheet from the left; Escape closes it and focus returns. */
export const MobileNavOpensAsSheet: Story = {
  play: async () => {
    const [width, height] = [window.innerWidth, window.innerHeight];
    await page.viewport(390, 844);
    try {
      const body = within(document.body);
      const menu = await body.findByRole('button', { name: 'Open navigation' });
      await userEvent.click(menu);
      const sheet = await body.findByRole('dialog', { name: 'Navigation' });
      await expect(sheet).toHaveAttribute('aria-modal', 'true');
      await waitFor(async () => {
        const box = sheet.getBoundingClientRect();
        await expect(box.left).toBe(0);
        await expect(box.width).toBe(280);
      });
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(body.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(menu).toHaveFocus());
    } finally {
      await page.viewport(width, height);
    }
  },
};

/** Widening past md with the sheet open closes it: the static sidebar takes over and no backdrop is left behind. */
export const WideningClosesTheSheet: Story = {
  play: async () => {
    const [width, height] = [window.innerWidth, window.innerHeight];
    await page.viewport(390, 844);
    try {
      const body = within(document.body);
      await userEvent.click(await body.findByRole('button', { name: 'Open navigation' }));
      await body.findByRole('dialog', { name: 'Navigation' });
      await page.viewport(1280, 844);
      await waitFor(() => expect(document.querySelector('[data-slot="sheet-backdrop"]')).toBeNull());
      await expect(body.queryByRole('dialog')).toBeNull();
    } finally {
      await page.viewport(width, height);
    }
  },
};
