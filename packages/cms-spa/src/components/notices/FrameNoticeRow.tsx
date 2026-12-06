import {
  Banner,
  type BannerVariant,
  Button,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogRoot,
  IconButton,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
  X01Icon,
} from '@conloca/ui';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cn } from '../../utils/cn.js';
import { type FrameNotice, type FrameNoticeRows, frameNotices } from './frame-notices.js';

const VARIANT = { neutral: 'info', warning: 'warning', danger: 'danger' } satisfies Record<
  FrameNotice['tone'],
  BannerVariant
>;

/** The frame's notices: each pinned item on its own line, then the first of the rest with "{n} more". 0px when quiet. */
export function FrameNoticeRow({ pinned, first, more }: FrameNoticeRows) {
  if (pinned.length === 0 && first === null) return null;
  return (
    <div className="frame-notice-row flex shrink-0 flex-col">
      {pinned.map((notice) => (
        <FrameNoticeBanner key={notice.id} notice={notice} />
      ))}
      {first ? <FrameNoticeBanner notice={first} more={more} /> : null}
      {/* The folded notices sit in a closed popover, so name them for screen readers here. */}
      <span className="sr-only" aria-live="polite">
        {more.map((notice) => notice.text).join(' ')}
      </span>
    </div>
  );
}

/** One notice as a `Banner`: a single line in the row, or whole inside a popover. */
export function FrameNoticeBanner({
  notice,
  layout = 'strip',
  more = [],
}: {
  notice: FrameNotice;
  layout?: 'strip' | 'inline';
  more?: readonly FrameNotice[];
}) {
  const strip = layout === 'strip';
  // A line standing for several notices keeps its Review while open, as they settle down to one.
  const review =
    notice.review ??
    (notice.items
      ? { count: notice.items.length, content: <Items notice={notice} />, onlyWhileOpen: notice.items.length < 2 }
      : null);
  return (
    <Banner
      variant={VARIANT[notice.tone]}
      layout={layout}
      {...(notice.alert ? { role: 'alert' } : {})}
      data-notice={notice.id}
      data-field-anchor={notice.anchor}
      data-testid={notice.testId}
      className={cn('frame-notice', strip && !notice.body && 'min-h-9 py-0')}
      actions={
        <>
          {[notice.action, ...(notice.otherActions ?? [])].map((action) =>
            action ? (
              // The main action keeps its key as its label changes ("Copied"), so it keeps focus.
              <Button
                key={action === notice.action ? 'action' : action.label}
                variant="secondary"
                size="sm"
                disabled={action.disabled}
                onClick={action.run}
              >
                {action.label}
              </Button>
            ) : null,
          )}
          {review ? <Review title={notice.text} {...review} /> : null}
          {more.length > 0 ? <MorePopover notices={more} /> : null}
          {notice.dismiss ? (
            <IconButton icon={X01Icon} label="Dismiss" size="sm" tooltipAlign="end" onClick={notice.dismiss} />
          ) : null}
        </>
      }
    >
      <span
        className={cn('frame-notice__text whitespace-pre-line', strip && 'block truncate')}
        title={strip ? notice.text : undefined}
      >
        {notice.text}
      </span>
      {notice.body}
    </Banner>
  );
}

function Items({ notice }: { notice: FrameNotice }) {
  return (
    <div className="flex flex-col gap-2">
      {notice.items?.map((item) => (
        <FrameNoticeBanner key={item.id} notice={item} layout="inline" />
      ))}
    </div>
  );
}

function Review({
  title,
  count,
  content,
  onlyWhileOpen = false,
}: {
  title: string;
  count: number;
  content: ReactNode;
  /** Hide the trigger unless already open. */
  onlyWhileOpen?: boolean;
}) {
  // The surface is chosen as Review opens and kept until it closes, so settling a field never swaps it.
  const [surface, setSurface] = useState<'popover' | 'dialog' | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (onlyWhileOpen && surface === null) return null;
  return (
    <>
      <PopoverRoot
        open={surface === 'popover'}
        onOpenChange={(open) => setSurface(open ? (count > 3 ? 'dialog' : 'popover') : null)}
      >
        <PopoverTrigger ref={trigger} render={<Button variant="secondary" size="sm" />}>
          Review
        </PopoverTrigger>
        <PopoverContent align="end" aria-label={title} className="max-h-[70vh] w-[min(40rem,90vw)] overflow-y-auto">
          {content}
        </PopoverContent>
      </PopoverRoot>
      <DialogRoot open={surface === 'dialog'} onOpenChange={(open) => !open && setSurface(null)}>
        <DialogContent size="lg" finalFocus={trigger}>
          <DialogHeader title={title} />
          <DialogBody className="pb-6">{content}</DialogBody>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

function MorePopover({ notices }: { notices: readonly FrameNotice[] }) {
  return (
    <PopoverRoot>
      <PopoverTrigger render={<Button variant="ghost" size="sm" />}>{`${notices.length} more`}</PopoverTrigger>
      <PopoverContent align="end" aria-label="More notices" className="flex w-[min(32rem,90vw)] flex-col gap-2">
        {notices.map((notice) => (
          <FrameNoticeBanner key={notice.id} notice={notice} layout="inline" />
        ))}
      </PopoverContent>
    </PopoverRoot>
  );
}

interface NoticeStore {
  set: (part: symbol, notices: readonly FrameNotice[]) => void;
  subscribe: (listener: () => void) => () => void;
  read: () => readonly FrameNotice[];
}

/** The notices each part of an editor publishes, gathered for one row. */
function createNoticeStore(): NoticeStore {
  const parts = new Map<symbol, readonly FrameNotice[]>();
  const listeners = new Set<() => void>();
  let all: readonly FrameNotice[] = [];
  const set = (part: symbol, notices: readonly FrameNotice[]) => {
    if (notices.length === 0 && !parts.has(part)) return;
    if (notices.length === 0) parts.delete(part);
    else parts.set(part, notices);
    all = [...parts.values()].flat();
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return { set, subscribe, read: () => all };
}

const NoticeStore = createContext<NoticeStore | null>(null);

/** Gathers the notices of everything inside into the one `FrameNoticeOutlet` it holds. */
export function FrameNoticeScope({ children }: { children: ReactNode }) {
  const [store] = useState(createNoticeStore);
  return <NoticeStore.Provider value={store}>{children}</NoticeStore.Provider>;
}

/** Where the scope's row shows. */
export function FrameNoticeOutlet() {
  const store = useContext(NoticeStore);
  const notices = useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.read ?? noNotices);
  return <FrameNoticeRow {...frameNotices(notices)} />;
}

const noSubscribe = () => () => undefined;
const NONE: readonly FrameNotice[] = [];
const noNotices = () => NONE;

/** Puts `notices` in the scope's row; outside a scope (a lone editor part) they show as a row of their own here. */
export function FrameNotices({ notices }: { notices: readonly FrameNotice[] }) {
  const store = useContext(NoticeStore);
  const [part] = useState(() => Symbol('frame notices'));
  useEffect(() => {
    store?.set(part, notices);
  }, [store, part, notices]);
  useEffect(() => () => store?.set(part, NONE), [store, part]);
  return store ? null : <FrameNoticeRow {...frameNotices(notices)} />;
}
