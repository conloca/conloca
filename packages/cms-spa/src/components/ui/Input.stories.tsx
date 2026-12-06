import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';
import { contrast } from '../editor/wcag-contrast.js';
import { Input, Textarea } from './index.js';

/** A filled input and an empty one showing its placeholder, at both sizes, plus a textarea, on a panel. */
function Fields() {
  return (
    <div data-testid="panel" className="flex w-80 flex-col gap-3 p-6 bg-panel">
      <Input data-testid="filled" aria-label="Title" defaultValue="Pricing" />
      <Input data-testid="empty" aria-label="Slug" size="sm" placeholder="pricing-page" />
      <Input aria-label="Invalid" aria-invalid defaultValue="no spaces allowed" />
      <Input aria-label="Disabled" disabled defaultValue="Locked" />
      <Textarea aria-label="Description" placeholder="What the page is about" />
    </div>
  );
}

const meta = {
  title: 'UI/Input',
  render: () => <Fields />,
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

/** The typed text and the placeholder both read at 4.5:1 on the panel, in both themes. */
export const TextAndPlaceholderReadInBothThemes: Story = {
  play: async ({ canvasElement }) => {
    const get = (id: string) => within(canvasElement).getByTestId(id);
    const ratios = () => {
      const panel = getComputedStyle(get('panel')).backgroundColor;
      return {
        text: contrast(getComputedStyle(get('filled')).color, panel) >= 4.5,
        placeholder: contrast(getComputedStyle(get('empty'), '::placeholder').color, panel) >= 4.5,
      };
    };
    await waitFor(async () => {
      await expect(ratios()).toEqual({ text: true, placeholder: true });
    });
    document.documentElement.classList.add('dark');
    await waitFor(async () => {
      await expect(ratios()).toEqual({ text: true, placeholder: true });
    });
  },
};

/** Tab lands on the first input and draws the focus role, not the browser's blue. */
export const TabShowsTheFocusRole: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    const first = within(canvasElement).getByTestId('filled');
    await expect(first).toHaveFocus();
    const probe = document.createElement('div');
    probe.style.color = 'var(--conloca-ds-role-focus)';
    document.body.appendChild(probe);
    const focus = getComputedStyle(probe).color;
    probe.remove();
    await waitFor(async () => {
      const style = getComputedStyle(first);
      await expect({ width: style.outlineWidth, colour: style.outlineColor }).toEqual({ width: '2px', colour: focus });
    });
  },
};
