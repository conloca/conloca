import {
  Alert01Icon,
  AlertTriangleIcon,
  Badge,
  Button,
  Check01Icon,
  ChevronDownIcon,
  DotsHorizontalIcon,
  IconButton,
  LinkExternalIcon,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRoot,
  MenuTrigger,
  Spinner,
  Tooltip,
  Type01Icon,
} from '@conloca/ui';
import cn from 'clsx';
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { SaveState } from '../../types.js';
import { useHoldsWindowText } from '../../unsaved-work.js';

/**
 * The header folds its actions behind More actions under 40em of its own width. Controls that differ folded and wide
 * (PageDraftMenu's ⋯ and its buttons in the panel) use these, so the width lives in one place.
 */
export const HEADER_WIDE_ONLY = '@max-[40em]:hidden';
export const HEADER_FOLDED_ONLY = '@min-[40em]:hidden';

/**
 * Under 12em of header (a 320 phone at 200 % zoom) the badge folds to its icon: its words drop to no size but stay for
 * assistive tech, and each state keeps its own shape, so colour is not all that tells them apart.
 */
const FOLD =
  '@max-[12em]:min-h-0 @max-[12em]:rounded-full @max-[12em]:p-[3px] @max-[12em]:text-[0px] @max-[12em]:[&_svg]:size-3';
const FOLD_ICON = 'hidden @max-[12em]:block';

/** The save state as a badge; nothing while the page is clean. */
function SaveStatusBadge({ saveState }: { saveState: SaveState }) {
  switch (saveState) {
    case 'saving':
      return (
        <Badge className={FOLD}>
          <Spinner size="sm" decorative />
          Saving…
        </Badge>
      );
    case 'saved':
      return (
        <Badge tone="success" className={FOLD}>
          <Check01Icon size={12} className={FOLD_ICON} />
          Saved
        </Badge>
      );
    case 'error':
      return (
        <Badge tone="danger" className={FOLD}>
          <Alert01Icon size={12} className={FOLD_ICON} />
          Not saved
        </Badge>
      );
    case 'conflict':
      return (
        <Badge tone="warning" className={FOLD}>
          <AlertTriangleIcon size={12} className={FOLD_ICON} />
          Conflict
        </Badge>
      );
    default:
      return null;
  }
}

/**
 * The save state in a fixed-width slot, so the controls beside it do not move as it changes. The slot is the live
 * region and is always there: a region inserted together with its text is often not announced.
 */
export function SaveStatusSlot({ saveState }: { saveState: SaveState }) {
  const windowText = useHoldsWindowText();
  return (
    <span role="status" aria-label="Save status" className="inline-flex w-24 shrink-0 justify-end @max-[12em]:w-auto">
      <SaveStatusBadge saveState={windowText && saveState === 'saved' ? 'idle' : saveState} />
    </span>
  );
}

/**
 * Save says only Save (or the caller's `label`); the state is the badge's. A failed or conflicting save stays clickable
 * with no new edits.
 * Disabled, it stays in the tab order (`aria-disabled`), so keyboard focus shows the tooltip saying why and a screen
 * reader reads the same reason as its description; `describedBy` names an element of the editor's own that says it
 * instead.
 */
export function SaveButton({
  saveState,
  isDirty,
  onSave,
  disabled = false,
  describedBy,
  testId,
  label = 'Save',
}: {
  saveState: SaveState;
  isDirty: boolean;
  onSave: () => void;
  disabled?: boolean;
  describedBy?: string;
  testId?: string;
  label?: string;
}) {
  const reasonId = useId();
  const clean = !isDirty && saveState !== 'error' && saveState !== 'conflict';
  const reason = clean ? 'No changes to save' : '';
  return (
    // Always wrapped, so the button keeps its element (and focus) when a save turns the page clean.
    <Tooltip content={reason} side="bottom">
      <Button
        variant="secondary"
        onClick={onSave}
        disabled={disabled || clean || saveState === 'saving'}
        focusableWhenDisabled
        aria-describedby={describedBy ?? (reason ? reasonId : undefined)}
        data-testid={testId}
      >
        {label}
      </Button>
      {reason && !describedBy && (
        <span id={reasonId} className="sr-only">
          {reason}
        </span>
      )}
    </Tooltip>
  );
}

/**
 * Opens the page on the site. Resolve against the site (siteBaseUrl), not the editor origin — the same rule Puck's
 * preview links follow: a bare relative pathname would open the page on the editor's own origin.
 */
export function PublishedPageLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Open published page in a new tab"
      title="Open published page"
      className="p-2 rounded text-muted hover:bg-hover"
    >
      <LinkExternalIcon size={16} aria-hidden />
    </a>
  );
}

export type LookPicker = { current: string; available: string[]; onChange: (name: string) => void };

/** In More actions the arrows move focus without switching the preview until the author activates a choice. */
function FoldedLooks({ current, available, onChange }: LookPicker) {
  return (
    <fieldset className={cn('w-full min-w-0 border-b border-line pb-2', HEADER_FOLDED_ONLY)}>
      <legend className="px-2 py-1 font-mono-eyebrow text-muted">Preview as</legend>
      {available.map((name, index) => (
        <Button
          key={name}
          variant="ghost"
          className="w-full justify-start text-foreground"
          title={name}
          aria-pressed={name === current}
          tabIndex={name === current ? 0 : -1}
          onClick={() => onChange(name)}
          onKeyDown={(event) => {
            const next = event.key === 'ArrowDown' || event.key === 'ArrowRight';
            if (!next && event.key !== 'ArrowUp' && event.key !== 'ArrowLeft') return;
            event.preventDefault();
            const buttons = event.currentTarget.parentElement?.querySelectorAll('button');
            buttons?.[(index + (next ? 1 : -1) + available.length) % available.length]?.focus();
          }}
        >
          <Check01Icon size={16} aria-hidden="true" className={cn('shrink-0', name !== current && 'invisible')} />
          <span className="truncate">{name}</span>
        </Button>
      ))}
    </fieldset>
  );
}

/**
 * An editor's header row: back control and "Edit: …" title on the left, an optional status line under the title, and
 * the save status and actions right-aligned. It is always one row: the title truncates to make room for the actions,
 * and under 40em (the header's own width, so the user's text size moves it) the actions fold behind "More actions",
 * which shows them in a panel below the row while the save status and the formatting toggle stay on the row.
 */
export function EditorHeader({
  back,
  title,
  looks,
  status,
  saveStatus,
  formatting,
  actions,
}: {
  back: ReactNode;
  /** The title text; the loading skeleton passes it drawn as a skeleton shape. */
  title: ReactNode;
  looks?: LookPicker | undefined;
  status?: ReactNode;
  /** The SaveStatusSlot, kept on the row when the actions fold. */
  saveStatus?: ReactNode;
  /** On a folded header, a toggle on the row shows the MDX formatting toolbar above the document. */
  formatting?: { open: boolean; onOpenChange: (open: boolean) => void };
  actions: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const lookTrigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const previousFormattingOpen = useRef(formatting?.open ?? false);
  // Observe the trigger itself: the container query hides it even when only the text size changes.
  useEffect(() => {
    const trigger = lookTrigger.current;
    if (!trigger || (!open && !menuOpen)) return undefined;
    const observer = new ResizeObserver(() => {
      if (trigger.checkVisibility()) {
        if (!open) return;
        setOpen(false);
        trigger.focus();
      } else if (menuOpen) {
        setMenuOpen(false);
        document.getElementById(`${panelId}-toggle`)?.focus();
      }
    });
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [menuOpen, open, panelId]);
  // Escape or a tap outside the row closes the open panel; Escape gives focus back to its toggle.
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: KeyboardEvent) => {
      // A menu or dialog inside the panel takes its own Escape first (it prevents the default).
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setOpen(false);
      document.getElementById(`${panelId}-toggle`)?.focus();
    };
    const tapOutside = (event: PointerEvent) => {
      const row = rowRef.current;
      if (!row || (event.target instanceof Node && row.contains(event.target))) return;
      // A control in the panel with its own popup open (the locale list) draws that popup outside the row.
      if (row.querySelector(`[aria-expanded="true"]:not([id="${panelId}-toggle"])`)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', tapOutside);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', tapOutside);
    };
  }, [open, panelId]);
  // An action in the panel closes it, so a toast it raises does not land on the panel's other actions; focus goes back
  // to More actions, as on Escape. A menu or dialog the action opened keeps the panel and its own focus rules.
  const closeAfterAction = (event: MouseEvent<HTMLDivElement>) => {
    const panel = event.currentTarget;
    const control = event.target instanceof Element ? event.target.closest('button, a') : null;
    // A click inside a portal (an open dialog's) bubbles here through React but is not in the panel.
    if (!control || !panel.contains(control)) return;
    if (control.hasAttribute('aria-haspopup') || control.hasAttribute('aria-expanded')) return;
    requestAnimationFrame(() => {
      const row = rowRef.current;
      const active = document.activeElement;
      if (active && active !== document.body && !row?.contains(active)) return;
      if (row?.querySelector(`[aria-expanded="true"]:not([id="${panelId}-toggle"])`)) return;
      setOpen(false);
      document.getElementById(`${panelId}-toggle`)?.focus();
    });
  };
  const toggleFormatting = () => {
    if (!formatting) return;
    formatting.onOpenChange(!formatting.open);
    setOpen(false);
  };
  const formattingOpen = formatting?.open ?? false;
  const onFormattingOpenChange = formatting?.onOpenChange;
  // Escape from the open toolbar or the row closes the toolbar; a popup the toolbar opened (the block-type list) is
  // drawn elsewhere and takes its own Escape, as does the open panel.
  useEffect(() => {
    if (!formattingOpen || !onFormattingOpenChange || open) return undefined;
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node)) return;
      const row = rowRef.current;
      const toolbar = row?.closest('.conloca-editor-route')?.querySelector('.mdxeditor-toolbar-wrap');
      if (!row?.contains(event.target) && !toolbar?.contains(event.target)) return;
      onFormattingOpenChange(false);
    };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [formattingOpen, onFormattingOpenChange, open]);
  useEffect(() => {
    const next = formatting?.open ?? false;
    if (next === previousFormattingOpen.current) return;
    previousFormattingOpen.current = next;
    if (!next) {
      document.getElementById(`${panelId}-formatting`)?.focus();
      return;
    }
    const controls = rowRef.current
      ?.closest('.conloca-editor-route')
      ?.querySelectorAll<HTMLElement>(
        '.mdxeditor-toolbar-wrap button, .mdxeditor-toolbar-wrap [role="radio"], .mdxeditor-toolbar-wrap [role="combobox"]',
      );
    if (!controls) return;
    for (const control of controls) {
      if (!control.checkVisibility() || control.matches(':disabled, [aria-disabled="true"]')) continue;
      control.focus();
      break;
    }
  }, [formatting?.open, panelId]);
  return (
    <header className="conloca-editor-header @container relative z-30 shrink-0 bg-overlay after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-line">
      <div
        ref={rowRef}
        className="relative flex items-center justify-between gap-x-4 px-4 py-2 @max-[40em]:gap-x-2 @max-[12em]:px-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          {back}
          <div className={cn('min-w-0', looks && '@min-[40em]:min-w-32 @min-[40em]:max-w-fit @min-[40em]:flex-1')}>
            <h1
              className="truncate text-base font-medium text-foreground"
              title={typeof title === 'string' ? title : undefined}
            >
              {title}
            </h1>
            {status}
          </div>
          {looks && (
            <MenuRoot open={menuOpen} onOpenChange={setMenuOpen}>
              <MenuTrigger
                ref={lookTrigger}
                render={
                  <Button variant="secondary" size="sm" className={cn('min-w-0 max-w-56 shrink', HEADER_WIDE_ONLY)} />
                }
                aria-label={`Preview as: ${looks.current}`}
                title={`Preview as: ${looks.current}`}
              >
                <span className="truncate">Preview as: {looks.current}</span>
                <ChevronDownIcon size={16} aria-hidden="true" className="shrink-0" />
              </MenuTrigger>
              <MenuContent
                className="max-w-[min(24rem,90vw)]"
                finalFocus={() =>
                  lookTrigger.current?.checkVisibility() ? true : document.getElementById(`${panelId}-toggle`)
                }
              >
                <MenuRadioGroup value={looks.current} onValueChange={looks.onChange} aria-label="Preview as">
                  {looks.available.map((name) => (
                    <MenuRadioItem key={name} value={name} title={name} closeOnClick>
                      <span className="truncate">{name}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuContent>
            </MenuRoot>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {saveStatus}
          {/* On the row, so one press shows or hides the toolbar. */}
          {formatting ? (
            <span className={cn('inline-flex', HEADER_FOLDED_ONLY)}>
              <IconButton
                id={`${panelId}-formatting`}
                icon={Type01Icon}
                label={formatting.open ? 'Hide formatting tools' : 'Show formatting tools'}
                tooltipSide="bottom"
                aria-expanded={formatting.open}
                onClick={toggleFormatting}
              />
            </span>
          ) : null}
          {/* Before the panel in the tab order, so Tab goes on into the panel it opens; drawn last. The span is
              the flex item: the kit's tooltip wraps the button in its own. */}
          <span className={cn('order-last inline-flex', HEADER_FOLDED_ONLY)}>
            <IconButton
              id={`${panelId}-toggle`}
              icon={DotsHorizontalIcon}
              label="More actions"
              tooltipSide="bottom"
              tooltipAlign="end"
              aria-expanded={open}
              aria-controls={panelId}
              onClick={() => setOpen(!open)}
            />
          </span>
          {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: listens for its controls' own activation, which a key press also fires as a click. */}
          <div
            id={panelId}
            onClick={open ? closeAfterAction : undefined}
            className={cn(
              'flex min-w-0 flex-wrap items-center justify-end gap-2',
              looks && open && '@max-[40em]:max-h-[calc(100dvh-5rem)] @max-[40em]:overflow-y-auto',
              open
                ? '@max-[40em]:absolute @max-[40em]:inset-x-2 @max-[40em]:top-full @max-[40em]:z-30 @max-[40em]:mt-1 @max-[40em]:justify-start @max-[40em]:rounded-[12px] @max-[40em]:bg-overlay @max-[40em]:p-2 @max-[40em]:shadow-floating @max-[40em]:outline @max-[40em]:outline-1 @max-[40em]:-outline-offset-1 @max-[40em]:outline-line'
                : '@max-[40em]:hidden',
            )}
          >
            {looks && open && <FoldedLooks {...looks} />}
            {actions}
          </div>
        </div>
      </div>
    </header>
  );
}
