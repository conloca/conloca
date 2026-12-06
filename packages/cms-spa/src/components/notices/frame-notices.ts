import type { ReactNode } from 'react';

export interface FrameNoticeAction {
  label: string;
  run: () => void;
  disabled?: boolean;
}

/** Where a notice ranks in the frame row; the first four never fold into "n more". */
export type FrameNoticeKind = 'held' | 'unsaved' | 'conflicts' | 'overwrite' | 'cached' | 'live';

/** One item `FrameNoticeRow` shows (spec §5c Frame row). */
export interface FrameNotice {
  id: string;
  kind: FrameNoticeKind;
  tone: 'neutral' | 'warning' | 'danger';
  text: string;
  /** Says it at once (`role="alert"`): a notice about work that is not saved. */
  alert?: boolean;
  /** A control under the text (a held view to copy by hand); the line grows to fit. */
  body?: ReactNode;
  action?: FrameNoticeAction | undefined;
  otherActions?: readonly FrameNoticeAction[];
  dismiss?: () => void;
  /** Behind "Review": a popover, or a large dialog past three rows. */
  review?: { count: number; content: ReactNode };
  /** The notices one line stands for ("{n} fields changed by teammates"), each whole behind its Review. */
  items?: readonly FrameNotice[];
  /** The field the notice is about, as `data-field-anchor`. */
  anchor?: string;
  testId?: string;
}

export interface FrameNoticeRows {
  pinned: FrameNotice[];
  first: FrameNotice | null;
  more: FrameNotice[];
}

export const decisionCount = (count: number) =>
  count === 1 ? '1 field needs a decision' : `${count} fields need a decision`;

/** The frame row's order: held, unsaved, conflicts, overwrites (several as one line) pinned; then cached, the rest. */
export function frameNotices(notices: readonly FrameNotice[]): FrameNoticeRows {
  const of = (kind: FrameNoticeKind) => notices.filter((notice) => notice.kind === kind);
  const overwrites = of('overwrite');
  const merged: FrameNotice[] =
    overwrites.length > 1
      ? [
          {
            id: 'overwrites',
            kind: 'overwrite',
            tone: 'warning',
            text: `${overwrites.length} fields changed by teammates`,
            items: overwrites,
          },
        ]
      : overwrites[0]
        ? // One id however many, so the line (and an open Review) survives a drop from two to one.
          [{ ...overwrites[0], id: 'overwrites', items: overwrites }]
        : [];
  const [first = null, ...more] = [...of('cached'), ...of('live')];
  return { pinned: [...of('held'), ...of('unsaved'), ...of('conflicts'), ...merged], first, more };
}
