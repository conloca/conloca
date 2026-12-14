import {
  Alert01Icon,
  Badge,
  Check01Icon,
  Clock01Icon,
  Copy01Icon,
  DotsHorizontalIcon,
  EyeIcon,
  File01Icon,
  FileCodeIcon,
  IconButton,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuTrigger,
  Spinner,
  TableCell,
  TableRow,
} from '@conloca/ui';
import cn from 'clsx';
import { Fragment, type ReactNode, useEffect, useRef, useState, useTransition } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Page } from '../../types.js';
import { pageStatusLabel } from '../../ui-config.js';
import { formatDate } from '../../utils/format-date.js';
import type { PageOpenHint } from '../editor/EditorBodySkeleton.js';

/*
 * The table's columns follow its own width (a container query on its wrapper), not the screen's: beside the editor's
 * side column a laptop screen leaves a phone's or a tablet's room. From 36rem Status and Modified get columns; from
 * 56rem Path and Locales do. Below that, a row shows the path and locales under its title and, below 36rem, the status
 * under its actions. The loading table lays out its placeholders with the same classes.
 */
/** Status and Modified. */
export const PAGE_MID_COLUMN_CLASS = 'hidden @min-[36rem]:table-cell';
/** Path and Locales. */
export const PAGE_WIDE_COLUMN_CLASS = 'hidden @min-[56rem]:table-cell';
/** The path and locales under the title, while the table has no Path and Locales columns. */
export const PAGE_PATH_UNDER_TITLE_CLASS = '@min-[56rem]:hidden';
/** A row's action buttons. */
export const PAGE_ACTIONS_CLASS =
  'flex flex-wrap items-center justify-end gap-2 @min-[36rem]:flex-nowrap @min-[36rem]:justify-start';
/** A narrow row's status, under its actions. */
export const PAGE_PHONE_STATUS_CLASS = 'mt-1 flex justify-end @min-[36rem]:hidden';

/** The built-in status names, shown where the site configures none. */
export const STATUS_LABEL = { draft: 'Draft', scheduled: 'Scheduled', published: 'Published' };

const STATUS_TONE = { draft: 'neutral', scheduled: 'warning', published: 'success' } as const;

/** The pending page icon fades as the delayed spinner fades in over it. */
const iconGivesWay =
  'opacity-0 transition-opacity duration-(--conloca-ds-duration-fast) delay-(--conloca-ds-spinner-delay)';

/** `text` with a line-break chance after each slash, so a name such as `@scope/package` wraps there, not mid-word. */
function breakAfterSlashes(text: string): ReactNode[] {
  let start = 0;
  return text.split(/(?<=\/)/).map((part) => {
    // Where the part starts in the text: a key that stays with it.
    const key = start;
    start += part.length;
    return (
      <Fragment key={key}>
        {part}
        {part.endsWith('/') && <wbr />}
      </Fragment>
    );
  });
}

/** Deletes the whole page after the parent validates its versions and confirms the operation. */
function PageDeleteMenu({ page, onDelete }: Pick<PageRowProps, 'page' | 'onDelete'>) {
  return (
    <MenuRoot>
      <MenuTrigger
        render={
          <IconButton
            icon={DotsHorizontalIcon}
            label={`More actions for ${page.title}`}
            size="sm"
            tooltipAlign="end"
            data-testid={`page-actions-${page.id}`}
          />
        }
      />
      <MenuContent align="end">
        <MenuItem danger onClick={() => onDelete(page.id)}>
          Delete
        </MenuItem>
      </MenuContent>
    </MenuRoot>
  );
}

/** Preserve path copying while the row's editor button covers its text. */
function CopyPathButton({ path, title }: { path: string; title: string }) {
  const [copyState, setCopyState] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle');
  const pending = useRef(false);
  useEffect(() => {
    // Feedback describes this attempt for two seconds; each row owns its expiry.
    const timer =
      copyState === 'copied' || copyState === 'failed'
        ? window.setTimeout(() => setCopyState('idle'), 2000)
        : undefined;
    return () => window.clearTimeout(timer);
  }, [copyState]);
  const copyPath = async () => {
    if (pending.current) return;
    pending.current = true;
    setCopyState('pending');
    try {
      await navigator.clipboard.writeText(path);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    } finally {
      pending.current = false;
    }
  };
  const message =
    copyState === 'copied' ? 'Copied page path.' : copyState === 'failed' ? 'Could not copy the path. Try again.' : '';
  return (
    <>
      <IconButton
        icon={copyState === 'copied' ? Check01Icon : copyState === 'failed' ? Alert01Icon : Copy01Icon}
        label={`Copy path for ${title}`}
        size="sm"
        // The actions sit at the table's right edge; a centred tooltip would widen its scroll box.
        tooltipAlign="end"
        onClick={copyPath}
        aria-disabled={copyState === 'pending'}
        className={copyState === 'failed' ? 'text-danger' : undefined}
      />
      <span role="status" aria-live="polite" className="sr-only">
        {message}
      </span>
    </>
  );
}

interface PageRowProps {
  site?: string;
  page: Page;
  selectedLocale: string;
  isMultiLocale: boolean;
  onPreview: (path: string) => void;
  onDelete: (pageId: string) => void;
  /** Short notes the host gives this page, shown under its title. */
  notes?: string[];
}

/**
 * One row of the Pages list. The row opens the page editor: the title is its button, and that button's
 * `::after` overlay stretches over the whole row. An identity transform supplies its containing block even
 * when an engine ignores positioning on table rows, so a click anywhere on the row
 * opens it, and Enter or Space on the focused title does too. The actions sit above the overlay, but only
 * their buttons take pointer events, so the gaps between them stay part of the row. The table wrapper
 * isolates the stacking context, so the raised actions never paint over dialogs.
 */
export function PageRow({ site, page, isMultiLocale, onPreview, onDelete, notes = [] }: PageRowProps) {
  const navigate = useNavigate();
  // A transition paints the pressed, busy row at once and keeps the list until the editor route can render.
  const [isPending, startTransition] = useTransition();
  const openEditor = (locale: string) => {
    // One tap opens the editor; repeats while it loads would stack duplicate history entries.
    if (isPending) return;
    // The editor draws the page's own header while it loads.
    const hint: PageOpenHint = { type: page.type, pathname: page.path, site };
    startTransition(() =>
      navigate(`/pages/${page.id}?locale=${encodeURIComponent(locale)}`, { state: { page: hint } }),
    );
  };
  const status = (
    <Badge tone={STATUS_TONE[page.status]} className="max-w-full whitespace-normal">
      {pageStatusLabel(page.status, STATUS_LABEL[page.status])}
    </Badge>
  );

  return (
    <TableRow
      aria-busy={isPending || undefined}
      className={cn(
        'relative [transform:translate(0)] transition-colors duration-[var(--conloca-ds-duration-fast)]',
        isPending && 'bg-pressed',
      )}
    >
      <TableCell>
        <div className="flex items-center gap-2 min-w-0">
          {/* While the editor opens, the spinner covers the page-type icon, so the title neither moves nor loses width.
              The icon fades on the spinner's delay, so a quick open never blinks it out with nothing in its place. */}
          <span className="relative h-4 w-4 shrink-0 text-muted">
            {page.type === 'mdx' ? (
              <FileCodeIcon className={cn('h-4 w-4', isPending && iconGivesWay)} aria-label="MDX page" />
            ) : (
              <File01Icon className={cn('h-4 w-4', isPending && iconGivesWay)} aria-label="Puck page" />
            )}
            {isPending && <Spinner decorative className="absolute inset-0" />}
          </span>
          {/* The MDX badge wraps under a title that fills the line, so a long word such as "documentation" keeps the
              title's whole width instead of breaking mid-word. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={() => openEditor(page.locales[0])}
              className="min-w-0 break-words font-medium text-left text-link transition-colors after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus"
              data-testid={`page-title-${page.id}`}
            >
              {breakAfterSlashes(page.title)}
            </button>
            {page.type === 'mdx' && (
              <span
                className="shrink-0 px-1.5 py-0.5 text-[0.625rem] font-medium uppercase tracking-wider bg-tint text-foreground rounded"
                aria-hidden
              >
                MDX
              </span>
            )}
          </div>
        </div>
        {notes.length > 0 ? (
          <ul className={cn('mt-1 flex flex-wrap gap-1')} data-testid={`page-notes-${page.id}`}>
            {notes.map((note) => (
              <li key={note}>
                <Badge>{note}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
        <div className={cn(PAGE_PATH_UNDER_TITLE_CLASS, 'mt-1 font-mono text-xs text-muted [overflow-wrap:anywhere]')}>
          {page.path}
        </div>
        {isMultiLocale && <LocaleChips locales={page.locales} className={cn(PAGE_PATH_UNDER_TITLE_CLASS, 'mt-1')} />}
      </TableCell>
      <TableCell className={PAGE_WIDE_COLUMN_CLASS}>
        <span className="text-muted font-mono text-xs [overflow-wrap:anywhere]">{page.path}</span>
      </TableCell>
      <TableCell className={PAGE_MID_COLUMN_CLASS}>{status}</TableCell>
      <TableCell className={cn(PAGE_MID_COLUMN_CLASS, 'text-muted')}>
        <div className="flex items-center gap-2 [overflow-wrap:anywhere]">
          <Clock01Icon className="h-4 w-4 shrink-0" />
          {formatDate(page.modified)}
        </div>
      </TableCell>
      {isMultiLocale && (
        <TableCell className={PAGE_WIDE_COLUMN_CLASS}>
          <LocaleChips locales={page.locales} testId="locale-indicator" />
        </TableCell>
      )}
      <TableCell>
        <div className={cn(PAGE_ACTIONS_CLASS, 'relative z-10 pointer-events-none [&_button]:pointer-events-auto')}>
          <IconButton
            icon={EyeIcon}
            label={`Preview ${page.title}`}
            size="sm"
            tooltipAlign="end"
            onClick={() => onPreview(page.path)}
            data-testid={`preview-${page.id}`}
          />
          <CopyPathButton key={page.path} path={page.path} title={page.title} />
          <PageDeleteMenu page={page} onDelete={onDelete} />
        </div>
        {/* On a phone the status sits under the actions, so the path keeps the title's whole width. */}
        <div className={PAGE_PHONE_STATUS_CLASS}>{status}</div>
      </TableCell>
    </TableRow>
  );
}

/** A page's locales as chips; only the Locales column's carry the test id, so a row counts each locale once. */
function LocaleChips({ locales, className, testId }: { locales: string[]; className?: string; testId?: string }) {
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {locales.map((locale) => (
        <span key={locale} className="px-2 py-1 text-xs bg-subtle rounded-md" data-testid={testId}>
          {locale}
        </span>
      ))}
    </div>
  );
}
