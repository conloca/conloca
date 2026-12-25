import { BaseMDXEditor } from '@conloca/mdx';
import '@conloca/mdx/style.css';
import { Puck } from '@puckeditor/core';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactNode } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import '../../main.css';
import { DrawerItemOverride } from '../editor/DrawerItemOverride.js';

/**
 * The focus role on every control of the editor's chrome: a 2px `--conloca-ds-role-focus` outline on `:focus-visible`,
 * never the browser's blue. Containers that hold the site's own content are left alone, so a site link keeps its own
 * focus style, or the browser's when it has none.
 */

const meta = {
  title: 'UI/FocusRing',
  parameters: { layout: 'fullscreen' },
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

/** `--conloca-ds-role-focus` resolved in the current theme. */
function focusRole(): string {
  const probe = document.createElement('div');
  probe.style.color = 'var(--conloca-ds-role-focus)';
  document.body.appendChild(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}

/** Focuses `el` the way a keyboard user does, so `:focus-visible` matches. */
async function keyboardFocus(el: HTMLElement): Promise<void> {
  await userEvent.keyboard('{Shift}');
  el.focus();
  await expect(el.matches(':focus-visible')).toBe(true);
}

async function expectFocusRole(el: HTMLElement): Promise<void> {
  const style = getComputedStyle(el);
  await expect({ style: style.outlineStyle, width: style.outlineWidth, colour: style.outlineColor }).toEqual({
    style: 'solid',
    width: '2px',
    colour: focusRole(),
  });
}

/** Runs `check` in the light theme, then in the dark one. */
async function inBothThemes(check: () => Promise<void>): Promise<void> {
  document.documentElement.classList.remove('dark');
  await check();
  document.documentElement.classList.add('dark');
  await check();
}

export const ChromeButtonsAndLinksShowTheFocusRole: Story = {
  render: () => (
    <div className="p-6 bg-page">
      <button type="button">Plain button</button> <a href="#chrome">Plain link</a>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await inBothThemes(async () => {
      await keyboardFocus(canvas.getByRole('button'));
      await expectFocusRole(canvas.getByRole('button'));
      await keyboardFocus(canvas.getByRole('link'));
      await expectFocusRole(canvas.getByRole('link'));
    });
  },
};

const overrides = {
  drawerItem: ({ children, name }: { children: ReactNode; name: string }) => (
    <DrawerItemOverride name={name}>{children}</DrawerItemOverride>
  ),
};

export const PuckDrawerItemShowsTheFocusRole: Story = {
  render: () => (
    <Puck
      config={{ components: { Blog: { render: () => <p>Blog</p> } } }}
      data={{ content: [], root: { props: {} } }}
      iframe={{ enabled: false }}
      overrides={overrides}
    />
  ),
  play: async ({ canvasElement }) => {
    const draggable = await within(canvasElement).findByTestId('drawer-item:Blog');
    // The override's role=button stop, the one review finding 4 found with no ring.
    const item = within(draggable).getByRole('button');
    await inBothThemes(async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      // Tab from the top of the page to the drawer item, the way a keyboard user gets there.
      for (let stop = 0; stop < 50 && document.activeElement !== item; stop++)
        // oxlint-disable-next-line eslint/no-await-in-loop -- one Tab at a time, each checked before the next
        await userEvent.tab();
      if (document.activeElement !== item) throw new Error('Tab never reached the item');
      await expect(item.matches(':focus-visible')).toBe(true);
      await expectFocusRole(item);
    });
  },
};

export const MdxBoldToggleShowsTheFocusRole: Story = {
  render: () => (
    <div className="conloca-mdx-editor-surround">
      <BaseMDXEditor value={'Some text\n'} onChange={() => {}} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const bold = await within(canvasElement).findByLabelText('Bold');
    await inBothThemes(async () => {
      await keyboardFocus(bold);
      await expectFocusRole(bold);
    });
  },
};

export const SiteLinkInTheMdxBodyKeepsItsOwnFocusStyle: Story = {
  render: () => (
    <div className="conloca-mdx-editor-surround">
      {/* Zero specificity in the global rule's own layer: only the exclusion lets it win. */}
      <style>{'@layer base{:where(.site-body a:focus-visible){outline:3px dotted rgb(1, 2, 3)}}'}</style>
      <div className="mdxeditor-root-contenteditable site-body">
        <a href="#site">A site link</a>
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('link');
    await keyboardFocus(link);
    const style = getComputedStyle(link);
    await expect([style.outlineStyle, style.outlineWidth, style.outlineColor]).toEqual([
      'dotted',
      '3px',
      'rgb(1, 2, 3)',
    ]);
  },
};

export const BareSiteLinkKeepsTheBrowserRing: Story = {
  render: () => (
    <div className="p-6">
      <div data-conloca-content-root="">
        <a href="#page">A link on the page</a>
      </div>
      <div className="mdxeditor-root-contenteditable">
        <a href="#body">A link in the body</a>
      </div>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const [onThePage, inTheBody] = within(canvasElement).getAllByRole('link');
    if (!onThePage || !inTheBody) throw new Error('both site links must render');
    await expectBrowserRing(onThePage);
    await expectBrowserRing(inTheBody);
  },
};

async function expectBrowserRing(link: HTMLElement): Promise<void> {
  await keyboardFocus(link);
  const style = getComputedStyle(link);
  await expect(style.outlineColor).not.toBe(focusRole());
  // The browser's own ring.
  await expect(style.outlineStyle).toBe('auto');
}
