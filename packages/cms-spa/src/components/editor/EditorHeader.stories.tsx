import { ArrowLeftIcon, Button, IconButton, Settings01Icon, X01Icon } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { type ComponentProps, useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { expectFitsTheScreen, largeText, smallViewport } from '../../../.storybook/reachable.js';
import '../../main.css';
import type { SaveState } from '../../types.js';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { Toaster, toast } from '../toast.js';
import { DocsPreviewButton } from './DocsPreviewButton.js';
import { EditorChromeToggles } from './EditorChromeToggles.js';
import { EditorHeader, SaveButton, SaveStatusSlot } from './EditorHeader.js';
import { LocaleSelector } from './LocaleSelector.js';
import { DOCS_PREVIEW_UNAVAILABLE } from './preview-availability.js';

/** The editors' shared header: back and "Edit: …" title left, save badge and actions right-aligned. */

const meta = {
  component: EditorHeader,
  parameters: { layout: 'fullscreen' },
  args: {
    back: <IconButton icon={ArrowLeftIcon} label="Back to pages" tooltipSide="bottom" onClick={fn()} />,
    title: 'Edit: /guides/writing-guidelines',
    saveStatus: <SaveStatusSlot saveState="error" />,
    actions: (
      <>
        <Button variant="secondary">Preview</Button>
        <SaveButton saveState="error" isDirty={false} onSave={fn()} />
        <Button>Publish</Button>
        <IconButton icon={Settings01Icon} label="Page settings" tooltipSide="bottom" />
        <IconButton icon={X01Icon} label="Exit editor" tooltipSide="bottom" />
      </>
    ),
  },
} satisfies Meta<typeof EditorHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The focused control's name. */
const focused = () => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent;

/** Every control is reachable by keyboard, in reading order. */
export const KeyboardReachable: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('heading', { name: 'Edit: /guides/writing-guidelines', level: 1 })).toBeVisible();
    await expect(canvas.getByRole('status')).toHaveTextContent('Not saved');
    await userEvent.tab();
    await expect(focused()).toBe('Back to pages');
    await userEvent.tab();
    await expect(focused()).toBe('Preview');
    await userEvent.tab();
    await expect(focused()).toBe('Save');
    await userEvent.tab();
    await expect(focused()).toBe('Publish');
    await userEvent.tab();
    await expect(focused()).toBe('Page settings');
    await userEvent.tab();
    await expect(focused()).toBe('Exit editor');
  },
};

const longLook = 'Magazine'.repeat(25);
const longTitle = 'Edit: fragments/'.padEnd(200, 'a');

function HeaderWithLooks(args: ComponentProps<typeof EditorHeader>) {
  const [current, onChange] = useState('Blog');
  return (
    <EditorHeader
      {...args}
      title={longTitle}
      looks={{ current, available: ['Blog', longLook], onChange }}
      formatting={{ open: false, onOpenChange: fn() }}
      actions={
        <>
          <LocaleSelector currentLocale="en" availableLocales={['en', 'fr']} onChange={fn()} />
          <EditorChromeToggles previewOpen onTogglePreview={fn()} />
          <SaveButton saveState="error" isDirty onSave={fn()} label="Save edits" />
        </>
      }
    />
  );
}

/** The trigger and title share the remaining width, even just above the fold. */
export const PreviewAsBesideTheTitle: Story = {
  render: HeaderWithLooks,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const screen = within(document.body);
    const trigger = canvas.getByRole('button', { name: 'Preview as: Blog' });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const blog = await screen.findByRole('menuitemradio', { name: 'Blog', checked: true });
    await waitFor(() => expect(blog).toHaveFocus());
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('menuitemradio', { name: longLook })).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(trigger).toHaveAccessibleName(`Preview as: ${longLook}`);
    await expect(trigger).toHaveAttribute('title', `Preview as: ${longLook}`);
    const header = canvas.getByRole('banner');
    header.style.width = '40em';
    await document.fonts.ready;
    const heading = canvas.getByRole('heading', { name: longTitle });
    await expect(heading).toHaveAttribute('title', longTitle);
    await expect(heading.clientWidth).toBeGreaterThanOrEqual(128);
    const labels = [heading, within(trigger).getByText(`Preview as: ${longLook}`)];
    await expect(labels.map((text) => text.scrollWidth > text.clientWidth)).toEqual([true, true]);
    await expect(labels.map((text) => getComputedStyle(text).textOverflow)).toEqual(['ellipsis', 'ellipsis']);
    await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
    await expect(canvas.getByRole('button', { name: 'Save edits' })).toBeVisible();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menuitemradio', { name: longLook, checked: true });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    header.style.removeProperty('width');
    await userEvent.click(trigger);
    await screen.findByRole('menuitemradio', { name: longLook, checked: true });
  },
};

/** The choices are part of More actions, not a second popup. Leave the selected look visible. */
export const PreviewAsInsideMoreActions: Story = {
  ...smallViewport('phone320'),
  render: HeaderWithLooks,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const header = canvas.getByRole('banner');
    header.style.maxWidth = '320px';
    await expect(canvas.queryByRole('button', { name: /^Preview as:/ })).toBeNull();
    await expect(canvas.getByRole('button', { name: 'Show formatting tools' })).toBeVisible();
    const more = canvas.getByRole('button', { name: 'More actions' });
    more.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    const group = () => within(canvas.getByRole('group', { name: 'Preview as' }));
    await expect(group().getByRole('button', { name: 'Blog', pressed: true })).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(group().getByRole('button', { name: longLook, pressed: false })).toHaveFocus();
    await userEvent.keyboard(' ');
    await waitFor(() => expect(more).toHaveFocus());
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    await expect(group().getByRole('button', { name: longLook, pressed: true })).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{Escape}');
    await expect(more).toHaveFocus();
    await userEvent.click(more);
    await expect(group().getByRole('button', { name: longLook, pressed: true })).toHaveAttribute('title', longLook);
    await expect(canvas.getByRole('combobox', { name: 'Locale' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Hide live preview' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Save edits' })).toBeVisible();
    await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
  },
};

export const CrossingTheFoldClosesPreviewAs: Story = {
  render: HeaderWithLooks,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const header = canvas.getByRole('banner');
    const trigger = canvas.getByRole('button', { name: 'Preview as: Blog' });
    await userEvent.click(trigger);
    await within(document.body).findByRole('menu');
    header.style.width = '39em';
    const more = canvas.getByRole('button', { name: 'More actions' });
    await waitFor(() => expect(within(document.body).queryByRole('menu')).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    await expect(canvas.getByRole('button', { name: 'Blog' })).toHaveFocus();
    header.style.removeProperty('width');
    await waitFor(() => expect(trigger).toHaveFocus());
    header.style.width = '39em';
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    header.style.removeProperty('width');
  },
};

/** The save status is drawn on the header's row, before More actions: not hidden, not moved into the panel. */
async function expectStatusOnTheRow(status: HTMLElement, more: HTMLElement) {
  const row = more.getBoundingClientRect();
  const rect = status.getBoundingClientRect();
  const onRow =
    rect.width > 0 && rect.top >= row.top - 8 && rect.bottom <= row.bottom + 8 && rect.right <= row.left + 0.5;
  await expect(onRow, 'the save status stays on the row').toBe(true);
}

/**
 * On a phone the header is one row — back, the truncated title (its full text in `title`), the save status and More
 * actions — at 100 % and at 200 % text and at 200 % zoom; More actions shows the rest inside the screen, by keyboard,
 * with the save status still on the row; Escape or a tap outside closes it.
 */
function headerIsOneRow(
  view: 'phone320' | 'phone390' | 'zoom320',
  text: 100 | 200,
  saveState: SaveState = 'error',
): Story {
  return {
    ...smallViewport(view),
    args: { saveStatus: <SaveStatusSlot saveState={saveState} /> },
    beforeEach: () => (text === 200 ? largeText() : undefined),
    play: async ({ canvasElement }) => {
      const header = canvasElement.querySelector('header');
      if (!header) throw new Error('No header.');
      const canvas = within(header);
      await document.fonts.ready;
      await expect(header.getBoundingClientRect().height).toBeLessThanOrEqual(text === 200 ? 112 : 56);
      await expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth);
      await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      const heading = canvas.getByRole('heading', { level: 1 });
      await expect(heading).toHaveAttribute('title', 'Edit: /guides/writing-guidelines');
      const more = canvas.getByRole('button', { name: 'More actions' });
      // Hidden too, so a status moved off the row fails the row check itself.
      const status = canvas.getByRole('status', { hidden: true });
      await expectStatusOnTheRow(status, more);
      await expect(canvas.getByRole('button', { name: 'Exit editor', hidden: true })).not.toBeVisible();
      await expectFitsTheScreen(header);
      more.focus();
      await userEvent.keyboard('{Enter}');
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      const outside = ['Preview', 'Save', 'Publish', 'Page settings', 'Exit editor'].filter((name) => {
        const rect = canvas.getByRole('button', { name }).getBoundingClientRect();
        return rect.left < 0 || rect.right > window.innerWidth;
      });
      await expect(outside, 'every action inside the screen').toEqual([]);
      await expectStatusOnTheRow(status, more);
      await userEvent.tab();
      await expect(focused()).toBe('Preview');
      await userEvent.keyboard('{Escape}');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(document.activeElement).toBe(more);
      await userEvent.click(more);
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await userEvent.click(document.body);
      await expect(more, 'a tap outside closes it').toHaveAttribute('aria-expanded', 'false');
    },
  };
}

export const HeaderIsOneRowOnAPhone = headerIsOneRow('phone320', 100);
export const HeaderIsOneRowOnAPhoneLargeText = headerIsOneRow('phone390', 200);
export const HeaderIsOneRowAt320ZoomedSaving = headerIsOneRow('zoom320', 100, 'saving');
export const HeaderIsOneRowAt320ZoomedSaved = headerIsOneRow('zoom320', 100, 'saved');
export const HeaderIsOneRowAt320ZoomedConflict = headerIsOneRow('zoom320', 100, 'conflict');
export const HeaderIsOneRowAt320ZoomedError = headerIsOneRow('zoom320', 100, 'error');

/**
 * On a phone an action in More actions closes the panel, so the toast it raises (under the frame's 4rem offset) lands
 * on the editor, not on Save and Cancel in a panel still open.
 */
export const AnActionClosesThePanelUnderItsToast: Story = {
  ...smallViewport('phone390'),
  beforeEach: () => {
    const previous = getUIConfig();
    configureUI({ ...previous, openPreview: async () => ({ ok: true }) });
    return () => {
      toast.dismiss();
      configureUI(previous);
    };
  },
  render: (args) => (
    <>
      <EditorHeader
        {...args}
        actions={
          <>
            <DocsPreviewButton />
            <SaveButton saveState="idle" isDirty onSave={fn()} />
            <Button variant="secondary">Cancel</Button>
          </>
        }
      />
      {/* The value the editor frame passes. */}
      <Toaster mobileTopOffset="4rem" />
    </>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    const header = within(canvasElement);
    const more = header.getByRole('button', { name: 'More actions' });
    await userEvent.click(more);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(header.getByRole('button', { name: /^Preview unavailable/ }));
    const item = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-sonner-toast]');
      if (!found) throw new Error('No toast yet.');
      return found;
    });
    await expect(item).toHaveTextContent(DOCS_PREVIEW_UNAVAILABLE);
    await waitFor(() => expect(more, 'the action closed the panel').toHaveAttribute('aria-expanded', 'false'));
    await expect(document.activeElement, 'focus goes back to More actions').toBe(more);
    await waitFor(() => expect(item.dataset.mounted).toBe('true'));
    await waitFor(() => expect(item.getAnimations()).toHaveLength(0));
    const box = item.getBoundingClientRect();
    const covered = ['Save', 'Cancel'].filter((name) => {
      const rect = header.getByRole('button', { name, hidden: true }).getBoundingClientRect();
      return rect.width > 0 && box.bottom > rect.top && box.top < rect.bottom && box.right > rect.left;
    });
    await expect(covered, 'the toast covers none of the header actions').toEqual([]);
  },
};

/**
 * Folded to its smallest (a 320 phone at 200 % zoom), each save state still differs by shape, not colour alone: its
 * own icon, and its words for assistive tech.
 */
export const FoldedSaveStatesDifferByShape: Story = {
  render: () => (
    <div className="@container w-[10em]">
      {(['saving', 'saved', 'conflict', 'error'] as const).map((state) => (
        <SaveStatusSlot key={state} saveState={state} />
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    const slots = within(canvasElement).getAllByRole('status');
    await expect(slots.map((slot) => slot.textContent)).toEqual(['Saving…', 'Saved', 'Conflict', 'Not saved']);
    const shapes = slots.map((slot) => {
      const icon = slot.querySelector('svg');
      return icon?.checkVisibility() && icon.getBoundingClientRect().width >= 10 ? icon.innerHTML : null;
    });
    await expect(shapes.every(Boolean), 'every state shows an icon').toBe(true);
    await expect(new Set(shapes).size, 'a different icon per state').toBe(4);
  },
};

/** At 1280 the header keeps every action in its row and no More actions. */
export const HeaderUnchangedOnADesktop: Story = {
  parameters: {
    viewport: { options: { desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '800px' } } } },
  },
  globals: { viewport: { value: 'desktop1280', isRotated: false } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Exit editor' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: 'More actions' })).toBeNull();
    await expect(canvasElement.querySelector('header')?.getBoundingClientRect().height).toBeLessThanOrEqual(56);
  },
};

/** At 200 % text on a phone the title, the buttons and the save badge double. */
export const TextGrowsWithTheTextSize: Story = {
  ...smallViewport('phone390'),
  beforeEach: () => largeText(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // A phone's header folds Publish behind More actions.
    await userEvent.click(canvas.getByRole('button', { name: 'More actions' }));
    await expect(
      [
        canvas.getByRole('heading', { level: 1 }),
        canvas.getByRole('button', { name: 'Publish' }),
        canvas.getByText('Not saved'),
      ].map((element) => getComputedStyle(element).fontSize),
    ).toEqual(['32px', '28px', '24px']);
  },
};

/** On a phone a title too long for the row ends in an ellipsis and names itself in full on hover. */
export const TruncatedTitleNamesItself: Story = {
  ...smallViewport('phone320'),
  args: { title: 'Edit: /guides/writing-guidelines-for-the-documentation-team-and-every-contributor' },
  play: async ({ canvasElement, args }) => {
    const heading = within(canvasElement).getByRole('heading', { level: 1 });
    await expect(heading.scrollWidth).toBeGreaterThan(heading.clientWidth);
    await expect(getComputedStyle(heading).textOverflow).toBe('ellipsis');
    await expect(heading).toHaveAttribute('title', args.title);
  },
};
