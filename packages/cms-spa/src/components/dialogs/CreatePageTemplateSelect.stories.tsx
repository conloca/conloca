import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { configureUI, getUIConfig } from '../../ui-config.js';
import { contrast } from '../editor/wcag-contrast.js';
import { CreatePageDialog } from './CreatePageDialog.js';

/**
 * The Template field of the Create New Page dialog. It is the shared Select, so it shows a chevron
 * and rings on hover and focus: authors can tell that the field is a dropdown, not a text input.
 * The content API answers in memory, with every path free.
 */

async function respond(): Promise<Response> {
  return new Response(JSON.stringify({ available: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const meta = {
  component: CreatePageDialog,
  parameters: { layout: 'fullscreen' },
  args: { open: true, onOpenChange: fn(), onCreatePage: fn(), site: 'default' },
  // The UI config and the content client are module state shared with every other story in the
  // preview, so put back what was installed rather than defaults.
  beforeEach: () => {
    const previousConfig = getUIConfig();
    const previousClient = getContentAPIClient();
    setContentAPIClient(new ContentAPIClient({ fetch: Object.assign(respond, { preconnect: fetch.preconnect }) }));
    configureUI({
      ...previousConfig,
      templates: {
        blog: { label: 'Blog Post', component: 'BlogPostTemplate', pathPrefix: '/blog/' },
        landing: { label: 'Landing page', component: 'LandingTemplate', description: 'Hero and sections' },
      },
    });
    return () => {
      configureUI(previousConfig);
      setContentAPIClient(previousClient);
    };
  },
} satisfies Meta<typeof CreatePageDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Closed: Blank is shown under the Template label, with the dropdown chevron drawn. */
export const TemplateSelectorClosed: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    const select = await dialog.findByRole('combobox', { name: 'Template' });
    await expect(select).toHaveDisplayValue('Blank');
    await expect(decodeURIComponent(getComputedStyle(select).backgroundImage)).toContain('<svg');
    await expect(getComputedStyle(select).appearance).toBe('none');
  },
};

/**
 * The selector carries the kit hover edge (its rule is checked in the Select stories) and takes the focus outline.
 * The browser test runner reuses one page for many story files, and an earlier file can leave the real
 * pointer where this selector renders; the browser then hovers it a moment later. So the story parks the
 * real pointer on the dialog title before checking the selector at rest, which needs the test runner.
 */
export const TemplateSelectorHoverAndFocus: Story = {
  tags: ['!dev', '!autodocs'],
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    const select = await dialog.findByRole('combobox', { name: 'Template' });
    const { userEvent: real } = await import('vitest/browser');
    await real.hover(dialog.getByRole('heading', { name: 'Create New Page' }));
    await expect(select.matches(':hover')).toBe(false);
    await expect(getComputedStyle(select).boxShadow).toBe('none');
    await expect(select.className).toContain('outline-hover-edge');
    select.focus();
    await expect(select).toHaveFocus();
    await expect(getComputedStyle(select).outlineWidth).toBe('2px');
  },
};

/** Every configured template is offered next to Blank, with its description when it has one. */
export const TemplateSelectorListsOptions: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    const select = await dialog.findByRole('combobox', { name: 'Template' });
    const labels = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    await expect(labels).toEqual(['Blank', 'Blog Post', 'Landing page - Hero and sections']);
  },
};

/** Regression: choosing a template still changes the value and moves the path under the template's prefix. */
export const SelectingTemplateChangesValueAndPath: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    await userEvent.type(await dialog.findByTestId('page-title-input'), 'Hello');
    await expect(dialog.getByTestId('page-path-input')).toHaveValue('/hello');
    const select = dialog.getByRole('combobox', { name: 'Template' });
    await userEvent.selectOptions(select, 'Blog Post');
    await expect(select).toHaveValue('blog');
    await expect(dialog.getByTestId('page-path-input')).toHaveValue('/blog/hello');
  },
};

/** Tab from the path field lands on the Template selector, then on the footer's Cancel and Create (primary last). */
export const TemplateSelectorKeyboardOrder: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    // Create takes focus only when enabled, so give the page a title and wait for the path check.
    await userEvent.type(await dialog.findByTestId('page-title-input'), 'Hello');
    await waitFor(() => expect(dialog.getByTestId('create-page-submit')).toBeEnabled());
    await userEvent.click(dialog.getByTestId('page-path-input'));
    await userEvent.tab();
    await expect(dialog.getByRole('combobox', { name: 'Template' })).toHaveFocus();
    await userEvent.tab();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.tab();
    await expect(dialog.getByTestId('create-page-submit')).toHaveFocus();
  },
};

/** The template dialog stays centered and fully visible at a phone viewport. */
export const TemplateDialogFitsOnPhone: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
  play: async () => {
    await expect(window.innerWidth).toBe(320);
    const body = within(document.body);
    // The Template field shows for a visual page only.
    await userEvent.click(await body.findByRole('radio', { name: 'Visual page (Puck)' }));
    await body.findByRole('combobox', { name: 'Template' });
    const dialog = body.getByRole('dialog', { name: 'Create New Page' });
    const rect = dialog.getBoundingClientRect();
    await expect(rect.left).toBeGreaterThanOrEqual(0);
    await expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
    await expect(Math.abs(rect.left - (window.innerWidth - rect.right))).toBeLessThanOrEqual(1);
  },
};

/**
 * The keyboard focus ring on the selected page type row's radio shows in both themes: the focus role at 2px, and the
 * filled radio stands out from the dialog's surface (WCAG 2.4.7, 1.4.11's 3:1).
 */
export const SelectedFormatShowsItsFocusRing: Story = {
  tags: ['!dev', '!autodocs'],
  beforeEach: () => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    return () => {
      root.classList.toggle('dark', wasDark);
    };
  },
  play: async () => {
    const body = within(document.body);
    const radio = await body.findByRole('radio', { name: 'Visual page (Puck)' });
    await userEvent.click(radio);
    const row = radio.closest('label');
    if (!row) throw new Error('the format radio has no choice row');
    radio.focus();
    await expect(radio).toBeChecked();
    await expect(radio.matches(':focus-visible')).toBe(true);
    const probe = document.createElement('div');
    probe.style.color = 'var(--conloca-ds-role-focus)';
    document.body.appendChild(probe);
    const themes = [false, true].map((dark) => {
      document.documentElement.classList.toggle('dark', dark);
      const style = getComputedStyle(radio);
      return {
        ring: { width: style.outlineWidth, colour: style.outlineColor },
        focus: getComputedStyle(probe).color,
        ratio: contrast(getComputedStyle(row).backgroundColor, style.outlineColor),
      };
    });
    probe.remove();
    await expect(themes.map(({ ring }) => ring)).toEqual(themes.map(({ focus }) => ({ width: '2px', colour: focus })));
    await expect(Math.min(...themes.map(({ ratio }) => ratio))).toBeGreaterThanOrEqual(3);
  },
};

/** The Template selector's focus outline, the dialog body's last field, is drawn whole: its scrolling body clips none of it. */
export const TemplateFocusOutlineIsWhole: Story = {
  play: async () => {
    const dialog = within(document.body);
    await userEvent.click(await dialog.findByRole('radio', { name: 'Visual page (Puck)' }));
    const select = await dialog.findByRole('combobox', { name: 'Template' });
    select.focus();
    await expect(select).toHaveFocus();
    const style = getComputedStyle(select);
    const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    await expect(reach).toBeGreaterThan(0);
    let clip = select.parentElement;
    while (clip && getComputedStyle(clip).overflowY === 'visible') clip = clip.parentElement;
    if (!clip) throw new Error('the dialog body does not scroll');
    const ring = select.getBoundingClientRect();
    const box = clip.getBoundingClientRect();
    await expect({
      top: ring.top - reach >= box.top,
      bottom: ring.bottom + reach <= box.top + clip.clientHeight,
    }).toEqual({ top: true, bottom: true });
  },
};
