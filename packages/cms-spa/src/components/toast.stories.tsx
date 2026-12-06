import type { Meta, StoryObj } from '@storybook/react-vite';
import '../main.css';
import { Button } from '@conloca/ui';
import { expect, waitFor, within } from 'storybook/test';
import { EditorHeader } from './editor/EditorHeader.js';
import { Toaster, toast } from './toast.js';

/** A page with a control in its top-right corner, where an app keeps its account menu. */
function ToastHarness() {
  return (
    <>
      <header style={{ display: 'flex', justifyContent: 'flex-end', padding: 8 }}>
        <button type="button">Account</button>
      </header>
      <Toaster />
    </>
  );
}

const meta = {
  title: 'Primitives/Toast',
  component: ToastHarness,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ToastHarness>;

export default meta;
type Story = StoryObj<typeof meta>;

interface ToastCase {
  message: string;
  description?: string;
  action?: string;
}

/** Shows the toast and checks it reads at the toast's width, stays a few lines tall and leaves the header clickable. */
function readableToast({ message, description, action }: ToastCase): Story['play'] {
  return async ({ canvasElement }) => {
    toast.dismiss();
    toast.error(message, {
      description,
      duration: Number.POSITIVE_INFINITY,
      ...(action === undefined ? {} : { action: { label: action, onClick: () => undefined } }),
    });
    const item = (await within(document.body).findByText(message)).closest<HTMLElement>('[data-sonner-toast]');
    if (item === null) throw new Error('The message is not inside a toast');
    await waitFor(() => expect(item.dataset.mounted).toBe('true'));
    await waitFor(() => expect(item.getAnimations()).toHaveLength(0));

    const box = item.getBoundingClientRect();
    const content = item.querySelector('[data-content]')?.getBoundingClientRect();
    await expect(content?.width).toBeGreaterThan(box.width / 2);
    await expect(box.height).toBeLessThan(200);
    const buttonRights = [...item.querySelectorAll('[data-button]')].map(
      (button) => button.getBoundingClientRect().right,
    );
    await expect(Math.max(box.left, ...buttonRights)).toBeLessThanOrEqual(box.right);

    const account = within(canvasElement).getByRole('button', { name: 'Account' });
    const at = account.getBoundingClientRect();
    await expect(document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2)).toBe(account);
  };
}

export const LongActionLabel: Story = {
  play: readableToast({
    message:
      'Changes this device may hold from before could not be read. They stay there; reload the page to try again.',
    action: "Continue without the open page's unsaved changes",
  }),
};

export const ShortActionLabel: Story = {
  play: readableToast({
    message: 'A new version is out. Reload to keep editing with the latest version.',
    action: 'Reload',
  }),
};

export const LongDescription: Story = {
  play: readableToast({
    message: "Couldn't create the link",
    description:
      'The server refused the request because the link would outlive the access it shares. Pick an earlier expiry date and try again.',
  }),
};

/** A phone page with an action pinned to the screen's bottom and, optionally, the app's 48px strip on top. */
function PhoneHarness({ strip = false }: { strip?: boolean }) {
  return (
    <>
      {strip ? <div data-testid="strip" style={{ position: 'fixed', top: 0, left: 0, right: 0, height: 48 }} /> : null}
      <button type="button" style={{ position: 'fixed', bottom: 0, left: 0, right: 0, height: 48 }}>
        Publish
      </button>
      <Toaster mobileTopOffset={strip ? 'calc(3rem + 0.5rem)' : undefined} />
    </>
  );
}

const overlaps = (a: DOMRect, b: DOMRect) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const PHONE390 = {
  parameters: {
    viewport: { options: { phone390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } } } },
  },
  globals: { viewport: { value: 'phone390', isRotated: false } },
};

function toastClearOfTheActions(strip: boolean): Story {
  return {
    ...PHONE390,
    render: () => <PhoneHarness strip={strip} />,
    play: async ({ canvasElement }) => {
      await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
      toast.dismiss();
      toast.error("Couldn't publish the page", { duration: Number.POSITIVE_INFINITY });
      const item = (await within(document.body).findByText("Couldn't publish the page")).closest<HTMLElement>(
        '[data-sonner-toast]',
      );
      if (item === null) throw new Error('The message is not inside a toast');
      await waitFor(() => expect(item.dataset.mounted).toBe('true'));
      await waitFor(() => expect(item.getAnimations()).toHaveLength(0));
      const box = item.getBoundingClientRect();
      const publish = within(canvasElement).getByRole('button', { name: 'Publish' }).getBoundingClientRect();
      await expect(overlaps(box, publish)).toBe(false);
      if (strip) {
        await expect(overlaps(box, within(canvasElement).getByTestId('strip').getBoundingClientRect())).toBe(false);
      }
      toast.dismiss();
    },
  };
}

/** On a phone a toast that reports a failure does not cover an action pinned to the bottom of the screen. */
export const PhoneToastLeavesBottomActions = toastClearOfTheActions(false);

/** In the app, the phone toast sits under the 48px strip, not over it. */
export const PhoneToastLeavesBottomActionsInTheApp = toastClearOfTheActions(true);

/** The editor frame on a phone: Save and the actions sit in its header; a toast must not cover them. */
export const PhoneToastLeavesTheFrameHeader: Story = {
  ...PHONE390,
  render: () => (
    <>
      <EditorHeader
        back={null}
        title="Edit: /guides/writing-guidelines"
        actions={
          <>
            <Button variant="secondary">Save</Button>
            <Button>Publish</Button>
          </>
        }
      />
      {/* The offset the editor frame gives its toaster. */}
      <Toaster mobileTopOffset="4rem" />
    </>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(document.documentElement.clientWidth).toBe(390));
    toast.dismiss();
    toast.error("Couldn't save the page", { duration: Number.POSITIVE_INFINITY });
    const item = (await within(document.body).findByText("Couldn't save the page")).closest<HTMLElement>(
      '[data-sonner-toast]',
    );
    if (item === null) throw new Error('The message is not inside a toast');
    await waitFor(() => expect(item.dataset.mounted).toBe('true'));
    await waitFor(() => expect(item.getAnimations()).toHaveLength(0));
    const header = canvasElement.querySelector('header')?.getBoundingClientRect();
    if (!header) throw new Error('No header');
    await expect(overlaps(item.getBoundingClientRect(), header)).toBe(false);
    toast.dismiss();
  },
};
