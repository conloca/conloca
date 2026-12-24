import 'sonner/dist/styles.css';
import {
  AlertTriangleIcon,
  buttonClasses,
  CheckCircle01Icon,
  InfoCircleIcon,
  Spinner,
  XCircle01Icon,
} from '@conloca/ui';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Toaster as SonnerToaster, type ToasterProps, toast } from 'sonner';
import { cn } from '../utils/cn.js';

/**
 * Toast primitive surface for `@conloca/cms-spa/toast`.
 *
 * Thin wrapper around [Sonner](https://sonner.emilkowal.ski/) so consumers
 * share the same toast vocabulary without each one re-mirroring Sonner's
 * defaults by hand. Mirrors the `./ui` and `./dialog` precedent: a
 * single subpath export, minimal additive surface, sonner's own API stays
 * the API.
 *
 * Shape:
 *
 * - `toast` is re-exported verbatim from sonner. Consumers call
 *   `toast.success(...)`, `toast.error(...)`, etc. directly.
 * - `Toaster` wraps `sonner`'s `Toaster` with cms-spa defaults:
 *     - `position="bottom-right"` — quiet corner that doesn't compete with
 *       a host app's top bar / banner stack. Below 640px it is `top-center`,
 *       `mobileTopOffset` from the top: at the bottom a phone toast covered
 *       pinned actions. Below 200px of CSS viewport (a phone at 200% zoom),
 *       it moves another 2rem down so it clears the first page controls.
 *     - `theme="system"` — Sonner reads `prefers-color-scheme` for its
 *       internal `data-sonner-theme` attribute. cms-spa's manual `.dark`
 *       class drives any Tailwind classes consumers add via `className` /
 *       `toastOptions.classNames` independently. The two dimensions don't
 *       fight; visual output matches cms-spa surfaces.
 *     - `richColors={false}` — keeps Sonner's accent system neutral so
 *       cms-spa's color tokens own the visual.
 *     - `toastOptions.classNames` — the message keeps at least 12rem and an
 *       action button that doesn't fit beside it wraps onto its own line.
 *       Sonner keeps the button on the message's line at full width, so a
 *       long label squeezed the message into a column one letter wide that
 *       ran up the whole page. The action is the editor's secondary small
 *       button. The `!` is needed: utilities sit in a cascade layer, which
 *       loses to Sonner's unlayered rules.
 *     - Sonner's colour variables read the role colours, so toasts flip with
 *       the editor's `.dark`; a failure toast says so in its text, with no fill.
 *     - The toaster stacks below the dialog backdrop, and an open modal makes
 *       it `inert`: Base UI leaves `aria-live` regions outside its modal
 *       reachable, so a toast action could otherwise be focused or clicked.
 *   All props spread last so consumers can override width, z-index,
 *   classNames, toastOptions, etc.
 *
 * Sonner's own stylesheet is loaded as a side-effect import at the top of
 * this file (`sonner/dist/styles.css`). Sonner already imports its CSS
 * internally, but the explicit re-import here documents the contract and
 * survives any future bundler that strips internal side-effect imports.
 *
 * Style provenance: the Tailwind classes baked into this wrapper are
 * scanned by consumer Tailwind compilations via the
 * `@source "../src/components/toast.tsx"` directive in
 * `styles/tailwind-theme.css`.
 */

export type { ExternalToast, ToastClassnames, ToasterProps, ToastT } from 'sonner';
export { toast } from 'sonner';

/**
 * The window event whose `detail` the page's `Toaster` shows as an error. The MDX editor raises it, importing only this
 * type: it loads on its own, and importing the toasts there would change what a page loads at start.
 */
export type ToastErrorEvent = 'conloca:toast-error';
const TOAST_ERROR: ToastErrorEvent = 'conloca:toast-error';

/** The `@conloca/ui` icons in place of Sonner's own, for every toast type. */
const TOAST_ICONS: ToasterProps['icons'] = {
  success: <CheckCircle01Icon size={16} />,
  info: <InfoCircleIcon size={16} />,
  warning: <AlertTriangleIcon size={16} />,
  error: <XCircle01Icon size={16} />,
  loading: <Spinner decorative />,
};

const TOAST_CLASS_NAMES = {
  toast: 'flex-wrap! text-sm! leading-5! shadow-floating!',
  content: 'basis-48!',
  actionButton: cn(
    buttonClasses({ variant: 'secondary', size: 'sm' }),
    'h-auto! min-h-[1.75rem] max-w-full whitespace-normal py-1 rounded-[8px]! px-[8px]! text-[0.75rem]! bg-panel! text-foreground! outline-1! outline-solid! outline-line! not-disabled:hover:bg-hover! focus-visible:outline-2! focus-visible:outline-focus!',
  ),
};

/** Sonner's colours from the role variables, and the stacking below the dialog backdrop (`z-40`). */
const TOASTER_CLASS =
  'z-30! [--normal-bg:var(--conloca-ds-role-overlay)]! [--normal-border:var(--conloca-ds-role-line)]! [--normal-text:var(--conloca-ds-role-foreground)]! [--border-radius:12px]!';

function subscribeToModals(onChange: () => void) {
  // Dialogs portal into the body, and a few hand-rolled ones render in place: watch for one being added or removed,
  // skipping edits inside rich-text surfaces, which are most of the mutations and never hold a dialog.
  const observer = new MutationObserver((records) => {
    if (records.some((record) => !(record.target instanceof Element && record.target.closest('[contenteditable]')))) {
      onChange();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}

/**
 * Inert while a modal dialog is open. The observer sets the attribute itself rather than through React state: the
 * dialogs it reacts to often mount or unmount on a library's timer, and a state update from there is outside any act().
 */
function InertUnderModal({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const update = () =>
      ref.current?.toggleAttribute('inert', document.querySelector('[role="dialog"][aria-modal="true"]') !== null);
    update();
    return subscribeToModals(update);
  }, []);
  return (
    <div ref={ref} className="contents">
      {children}
    </div>
  );
}

const PHONE = '(width < 40rem)';
const ZOOMED_PHONE = '(width < 12.5rem)';
function subscribeToPhone(onChange: () => void) {
  const queries = [window.matchMedia(PHONE), window.matchMedia(ZOOMED_PHONE)];
  for (const query of queries) query.addEventListener('change', onChange);
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange);
  };
}

export function Toaster({ mobileTopOffset = '0.5rem', ...props }: ToasterProps & { mobileTopOffset?: string }) {
  useEffect(() => {
    const show = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'string') toast.error(event.detail);
    };
    window.addEventListener(TOAST_ERROR, show);
    return () => window.removeEventListener(TOAST_ERROR, show);
  }, []);
  const viewport = useSyncExternalStore(
    subscribeToPhone,
    () =>
      window.matchMedia(ZOOMED_PHONE).matches ? 'zoomed-phone' : window.matchMedia(PHONE).matches ? 'phone' : 'wide',
    () => 'wide',
  );
  const phone = viewport !== 'wide';
  const top = viewport === 'zoomed-phone' ? `calc(${mobileTopOffset} + 2rem)` : mobileTopOffset;
  return (
    <InertUnderModal>
      <SonnerToaster
        position={phone ? 'top-center' : 'bottom-right'}
        // Sonner applies `mobileOffset` only below its own 600px; `offset` covers 600–640px.
        offset={phone ? { top } : undefined}
        mobileOffset={phone ? { top } : undefined}
        theme="system"
        richColors={false}
        className={TOASTER_CLASS}
        toastOptions={{ classNames: TOAST_CLASS_NAMES }}
        icons={TOAST_ICONS}
        {...props}
      />
    </InertUnderModal>
  );
}
