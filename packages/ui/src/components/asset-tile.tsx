import type { ReactNode, Ref } from 'react';
import { Checkbox } from './checkbox.js';
import { cn } from './cn.js';

/**
 * A media tile: radius 12, `bg-subtle`, 1px `line` outline (hover edge on hover), the name 12/16 `text-muted` under it.
 * Selected draws a 2px focus-colour outline and a checked `Checkbox` named by `checkboxLabel`. `children` overlay the
 * thumbnail (corner badges).
 */
export function AssetTile({
  src,
  alt,
  name,
  selected,
  onSelect,
  onOpen,
  checkboxLabel,
  frameRef,
  children,
}: {
  src?: string | null;
  /** Defaults to `name`. */
  alt?: string;
  name: string;
  /** Set only where tiles toggle (select mode); then the tile is a pressed/unpressed button. */
  selected?: boolean;
  onSelect?: () => void;
  /** Double click: open the asset's details. */
  onOpen?: () => void;
  checkboxLabel?: string;
  frameRef?: Ref<HTMLSpanElement>;
  children?: ReactNode;
}) {
  const interactive = onSelect !== undefined || onOpen !== undefined;
  const body = (
    <>
      <span
        ref={frameRef}
        data-slot="asset-tile-frame"
        className={cn(
          'relative flex aspect-square items-center justify-center overflow-hidden rounded-[12px] bg-subtle outline -outline-offset-1',
          selected ? 'outline-2 outline-focus' : 'outline-1 outline-line',
          interactive && !selected && 'group-hover:outline-hover-edge',
        )}
      >
        {src ? <img src={src} alt={alt ?? name} className="h-full w-full object-contain" loading="lazy" /> : null}
      </span>
      {/* The title shows a truncated name in full on hover. */}
      <span className="truncate text-left text-xs leading-4 text-muted" title={name}>
        {name}
      </span>
    </>
  );
  const column = 'flex w-full min-w-0 flex-col gap-1';
  return (
    <div data-slot="asset-tile" className="relative min-w-0">
      {interactive ? (
        <button
          type="button"
          onClick={onSelect}
          onDoubleClick={onOpen}
          aria-pressed={selected}
          aria-label={name}
          className={cn(
            column,
            'group cursor-pointer rounded-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
          )}
        >
          {body}
        </button>
      ) : (
        <div className={column}>{body}</div>
      )}
      {children}
      {selected && checkboxLabel && onSelect ? (
        <Checkbox
          checked
          onChange={onSelect}
          label={<span className="sr-only">{checkboxLabel}</span>}
          className="absolute right-2 bottom-7 rounded-[4px] bg-panel p-0.5"
        />
      ) : null}
    </div>
  );
}
