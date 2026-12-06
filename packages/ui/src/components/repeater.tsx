import { type ReactNode, useEffect, useRef } from 'react';
import { Button } from './button.js';

/**
 * A list of repeated field groups, each under a 1px left line with its own Remove, and an Add below. `items` are the
 * entries' stable keys; `renderItem` draws the fields for one. Each Remove is named by position ("Remove item 2"); after
 * a removal focus moves to the next row's Remove, or to Add when none is left.
 */
export function Repeater({
  items,
  renderItem,
  onAdd,
  onRemove,
  addLabel = 'Add item',
  removeLabel = 'Remove',
}: {
  items: readonly string[];
  renderItem: (key: string, index: number) => ReactNode;
  onAdd: () => void;
  onRemove: (index: number) => void;
  addLabel?: string;
  removeLabel?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const focusAfterRemove = useRef<{ index: number; length: number } | null>(null);
  // After every render, since a caller may mutate its key array in place. The pending focus is spent on the first
  // render after a Remove, and moves focus only if the list shrank and focus fell to the page with the removed button:
  // a declined removal or a later shrink someone else caused never steals focus from where the user is.
  useEffect(() => {
    const pending = focusAfterRemove.current;
    focusAfterRemove.current = null;
    if (pending === null || items.length >= pending.length) return;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const index = pending.index;
    // Only this list's own buttons: a row may hold a nested Repeater.
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>(
      ':scope > div > button[data-repeater-button], :scope > button[data-repeater-button]',
    );
    // The Remove buttons come first, Add last; past the last row that is Add.
    buttons?.[Math.min(index, buttons.length - 1)]?.focus();
  });
  return (
    <div ref={list} className="flex flex-col items-start gap-[8px]">
      {items.map((key, index) => (
        <div key={key} className="flex w-full items-start gap-[8px] border-l border-line pl-[12px]">
          <div className="min-w-0 flex-1">{renderItem(key, index)}</div>
          <Button
            data-repeater-button
            variant="ghost"
            size="sm"
            aria-label={`${removeLabel} item ${index + 1}`}
            onClick={() => {
              focusAfterRemove.current = { index, length: items.length };
              onRemove(index);
            }}
          >
            {removeLabel}
          </Button>
        </div>
      ))}
      <Button data-repeater-button variant="ghost" size="sm" onClick={onAdd}>
        {addLabel}
      </Button>
    </div>
  );
}
