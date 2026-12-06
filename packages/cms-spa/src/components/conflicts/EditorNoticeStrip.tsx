import { isRecord } from '@conloca/content-api/component-vocabulary';
import type { Config } from '@puckeditor/core';
import { useState } from 'react';
import type { PageRef } from '../../draft-tools.js';
import type { LiveMessage } from '../../live/messages.js';
import { type DocEditValue, useDocEdit, useDocRead, useLiveMessage } from '../../live/use-live.js';
import { cn } from '../../utils/cn.js';
import { FrameNotices } from '../notices/FrameNoticeRow.js';
import { decisionCount, type FrameNotice } from '../notices/frame-notices.js';
import { type ConflictLabel, resolveConflictLabel } from './conflict-label.js';
import { FieldConflictList } from './FieldConflictList.js';
import { conflictAge, conflictSource, draftToolsPage, samePage, usePageConflicts } from './use-page-conflicts.js';

type Overwritten = Extract<LiveMessage, { type: 'conloca:overwritten' }>;

export interface EditorNoticeStripProps {
  page: PageRef;
  /** The page's data as the editor holds it; labels resolve against it and `config` (Puck), else name the key. */
  data?: unknown;
  config?: Config;
  /** The page's shared doc key, where `Restore` writes; without it there is nothing to restore into. */
  docKey?: string;
  /**
   * Set where the fields panel shows each block's pickers (Puck): Review only links each field to its block. Without
   * it Review holds the full pickers.
   */
  onSelect?: (anchor: string) => void;
}

const NO_COMPONENTS: Config = { components: {} };

const fieldName = (label: ConflictLabel) => `${label.field}${label.component === null ? '' : ` on ${label.component}`}`;

/** A rich-text value is overwritten whole (`…props.body`), but its field is `…props.body.value`. */
export function overwriteFieldAnchor(message: Overwritten): string {
  return isRecord(message.value) && 'value' in message.value ? `${message.anchor}.value` : message.anchor;
}

/** An overwrite notice, with the teammate's value the field held when it arrived. */
type OpenOverwrite = Overwritten & { seen: DocEditValue };

/**
 * The page's open overwrite notices, one per anchor, newest kept; prose (`body#…`) merges and is never one. `read`
 * records the field's value at notice time, so Restore can tell a newer change from the one announced.
 */
export function useOverwrites(page: PageRef, read: (anchor: string) => DocEditValue = () => undefined) {
  const [notices, setNotices] = useState<OpenOverwrite[]>([]);
  useLiveMessage('conloca:overwritten', (message) => {
    if (!samePage(message, page) || message.anchor.startsWith('body#')) return;
    const notice = { ...message, seen: read(message.anchor) };
    setNotices((open) => [...open.filter((other) => other.anchor !== message.anchor), notice]);
  });
  const dismiss = (anchor: string) => setNotices((open) => open.filter((notice) => notice.anchor !== anchor));
  return { notices, dismiss };
}

/** The page's field clashes still to decide and the values teammates replaced, as frame notices. */
export function EditorNoticeStrip({ page, data, config = NO_COMPONENTS, docKey, onSelect }: EditorNoticeStripProps) {
  const { conflicts, pendingAnchor, goneAnchors, pick, error } = usePageConflicts(page);
  const { notices, dismiss } = useOverwrites(page, useDocRead(docKey ?? ''));
  const write = useDocEdit(docKey ?? '');
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // Only over the value announced: a newer one (theirs or a third person's) is never replaced unseen.
  const restore = (notice: OpenOverwrite) => {
    const result = write(notice.anchor, notice.value, { value: notice.seen });
    setRestoreError(result.ok ? null : result.message);
    if (result.ok || result.reason === 'changed') dismiss(notice.anchor);
  };

  const overwrites = notices.map(
    (notice): FrameNotice => ({
      id: `overwrite:${notice.anchor}`,
      kind: 'overwrite',
      tone: 'warning',
      text: `${notice.byName} changed ${resolveConflictLabel(overwriteFieldAnchor(notice), data, config).field}`,
      anchor: overwriteFieldAnchor(notice),
      action: docKey ? { label: 'Restore', run: () => restore(notice) } : undefined,
      dismiss: () => dismiss(notice.anchor),
    }),
  );
  // A refused restore leaves the teammate's value in place: the person's own value is not back.
  const refused: FrameNotice[] = restoreError
    ? [
        {
          id: 'restore-refused',
          kind: 'unsaved',
          tone: 'danger',
          alert: true,
          text: restoreError,
          dismiss: () => setRestoreError(null),
        },
      ]
    : [];
  const review = onSelect ? (
    <nav aria-label="Fields that need a decision" className={cn('flex flex-col items-start gap-2 text-sm')}>
      {conflicts.map((conflict) => (
        <button
          key={conflict.anchor}
          type="button"
          className={cn('text-link')}
          onClick={() => onSelect(conflict.anchor)}
        >
          {fieldName(resolveConflictLabel(conflict.anchor, data, config))}
        </button>
      ))}
    </nav>
  ) : (
    <div className={cn('flex flex-col gap-2')}>
      <FieldConflictList
        conflicts={conflicts}
        data={data}
        config={config}
        sourceLabel={conflictSource}
        age={(conflict) => conflictAge(conflict)}
        {...(pendingAnchor === undefined ? {} : { pendingAnchor })}
        goneAnchors={goneAnchors}
        showCount={false}
        onPick={(anchor, choice) => {
          const conflict = conflicts.find((candidate) => candidate.anchor === anchor);
          if (conflict) void pick(conflict, choice);
        }}
      />
      {error ? (
        <p role="alert" className={cn('text-sm text-red-04 dark:text-red-08')}>
          {error.text}
        </p>
      ) : null}
    </div>
  );
  const decisions: FrameNotice[] =
    conflicts.length === 0
      ? []
      : [
          {
            id: 'conflicts',
            kind: 'conflicts',
            tone: 'warning',
            text: decisionCount(conflicts.length),
            review: { count: conflicts.length, content: review },
          },
        ];

  return (
    <>
      <FrameNotices notices={[...refused, ...decisions, ...overwrites]} />
      {/* Says so when the last decision settles. */}
      {conflicts.length === 0 ? (
        <p role="status" className="sr-only">
          No fields need a decision
        </p>
      ) : null}
    </>
  );
}

/** The notices of an editor without Puck's fields panel (MDX, fragments, data): Review holds the full pickers; nothing without draft tools. */
export function DraftNoticeStrip({ id, locale, docKey }: { id: string | undefined; locale: string; docKey?: string }) {
  const page = draftToolsPage(id, locale);
  return page ? <EditorNoticeStrip page={page} {...(docKey === undefined ? {} : { docKey })} /> : null;
}
