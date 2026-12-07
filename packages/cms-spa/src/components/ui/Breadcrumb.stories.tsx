import { Breadcrumb } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';

const meta = {
  title: 'UI/Breadcrumb',
  render: () => (
    <div className="p-6 bg-page" data-testid="page">
      <Breadcrumb
        items={[
          { label: 'Assets', onClick: () => {} },
          { label: 'blog', href: '#blog' },
        ]}
        current="2024"
      />
    </div>
  ),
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

/** Parents read at 4.5:1 and the "/" separators at 3:1 on the page, in both themes; the last crumb is the page. */
export const SeparatorsAndCurrentReadInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = canvas.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(within(nav).getByText('2024')).toHaveAttribute('aria-current', 'page');
    const parents = [
      within(nav).getByRole('button', { name: 'Assets' }),
      within(nav).getByRole('link', { name: 'blog' }),
    ];
    const separators = within(nav).getAllByText('/');
    await expect(separators).toHaveLength(2);
    const readable = () => {
      const page = getComputedStyle(canvas.getByTestId('page')).backgroundColor;
      return {
        parents: parents.every((parent) => contrast(getComputedStyle(parent).color, page) >= 4.5),
        separators: separators.every((separator) => contrast(getComputedStyle(separator).color, page) >= 3),
      };
    };
    const all = { parents: true, separators: true };
    await expect(readable()).toEqual(all);
    const colours = () =>
      [canvas.getByTestId('page'), ...parents, ...separators]
        .map((el) => getComputedStyle(el).backgroundColor + getComputedStyle(el).color)
        .join();
    const light = colours();
    document.documentElement.classList.add('dark');
    await expect(document.documentElement).toHaveClass('dark');
    // Parents fade their colour; read once those transitions end. Two equal reads prove nothing: a busy
    // browser can hold a transition at its start colour across reads. Poll instead of awaiting `finished`:
    // the pointer, left wherever an earlier test put it, can hover a parent mid-fade, and a cut-short fade rejects.
    await waitFor(() => expect(canvasElement.getAnimations({ subtree: true })).toHaveLength(0));
    await expect(colours()).not.toBe(light);
    await expect(readable()).toEqual(all);
  },
};

/** Six crumbs show the first, a menu holding the middle three, and the last two. */
export const LongPathFoldsIntoAMenu: Story = {
  render: () => (
    <div className="p-6 bg-page">
      <Breadcrumb
        items={['Assets', 'brand', 'campaigns', '2024', 'spring'].map((label) => ({ label, onClick: () => {} }))}
        current="hero"
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const nav = within(within(canvasElement).getByRole('navigation', { name: 'Breadcrumb' }));
    const crumbs = nav.getAllByRole('listitem');
    await expect(crumbs).toHaveLength(4);
    await expect(crumbs[0]).toHaveTextContent('Assets');
    await expect(crumbs[2]).toHaveTextContent('spring');
    await expect(crumbs[3]).toHaveTextContent('hero');
    const more = within(crumbs[1]).getByRole('button', { name: 'Show 3 more' });
    await userEvent.click(more);
    const menu = await within(document.body).findByRole('menu');
    await expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['brand', 'campaigns', '2024']);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(more).toHaveFocus());
  },
};
