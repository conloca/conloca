import type { JsonObject, JsonValue } from '@conloca/content-api';
import type { DataCollectionEntry } from '@conloca/content-api-client';
import { DialogClose, DialogRoot, IconButton, SheetContent, X01Icon } from '@conloca/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { isJsonValue } from '../../live/messages.js';
import { useDataUrl } from './data-url.js';

/** The fields of `values` that hold JSON, as a row's values; a form may hold others for a moment. */
export const jsonFields = (values: DataCollectionEntry['data']): JsonObject =>
  Object.fromEntries(Object.entries(values).filter((field): field is [string, JsonValue] => isJsonValue(field[1])));

/**
 * The sheet on the right, full width on a phone: the collection's label over a title that takes the focus as it
 * opens, the actions and ×. Every way of closing it leaves `?entry=`, which the editor's leave guard may stop to ask;
 * closing gives the focus back to the row that opened it.
 */
export function PanelSheet({
  label,
  eyebrow,
  title,
  actions,
  children,
}: {
  label: string;
  eyebrow: ReactNode;
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  const { close } = useDataUrl();
  const heading = useRef<HTMLHeadingElement>(null);
  // What had the focus as the panel opened (the row, or Back's control); a link opened from nowhere has none.
  const [opener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });
  // Safari and Firefox on a Mac do not focus a clicked button, so the open row's button is the one to go back to.
  const openRow = useRef<HTMLElement | null>(null);
  useEffect(() => {
    openRow.current = document.querySelector<HTMLElement>('table [aria-current="true"]');
  }, []);
  return (
    <DialogRoot open onOpenChange={(open) => open || close()}>
      <SheetContent
        side="right"
        width="data"
        className="max-md:w-full"
        data-testid="edit-data-dialog"
        aria-label={label}
        initialFocus={heading}
        finalFocus={() => [opener, openRow.current].find((element) => element?.isConnected) ?? true}
      >
        <div className="flex items-start gap-2 border-b border-line px-6 py-4">
          <div className="min-w-0 flex-1">
            {eyebrow && <p className="text-xs leading-4 text-muted">{eyebrow}</p>}
            <h2
              ref={heading}
              tabIndex={-1}
              title={title}
              className="truncate text-lg leading-6 font-semibold text-foreground focus:outline-none"
            >
              {title}
            </h2>
          </div>
          {actions}
          <DialogClose render={<IconButton icon={X01Icon} label="Close" size="sm" tooltipAlign="end" />} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
      </SheetContent>
    </DialogRoot>
  );
}
