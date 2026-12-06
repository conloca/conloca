import type { ReactNode } from 'react';
import { cn } from './cn.js';
import { List, ListRow } from './list-row.js';

/** One side of a diff row; `blank` pads the side with no line opposite a change. */
export interface DiffCell {
  kind: 'added' | 'removed' | 'same' | 'blank';
  text: string;
}

const fills = {
  added: 'bg-success-subtle',
  removed: 'bg-danger-subtle',
  same: '',
  blank: 'bg-subtle',
} satisfies Record<DiffCell['kind'], string>;

/** The gutter says what changed, so colour is not the only cue. */
const gutters = { added: '+', removed: '−', same: '', blank: '' } satisfies Record<DiffCell['kind'], string>;

/**
 * Changed files as `ListRow`s on the left; the selected file side by side on the right in mono 12/16, added lines
 * `bg-success-subtle` with a "+" gutter, removed `bg-danger-subtle` with "−". `headers` name the two columns,
 * `lineNumbers` numbers each side's lines. `children` show above the lines (a load error, a binary file).
 */
export function DiffView({
  files,
  selectedFile,
  onSelectFile,
  lines,
  headers,
  lineNumbers = false,
  children,
}: {
  /** Each changed path with its change kind (added, modified, deleted), shown under the path. */
  files: readonly { path: string; change?: string }[];
  selectedFile?: string;
  onSelectFile: (file: string) => void;
  lines?: readonly { left: DiffCell; right: DiffCell }[];
  headers?: { left: ReactNode; right: ReactNode };
  lineNumbers?: boolean;
  children?: ReactNode;
}) {
  // Each side counts its own lines; a blank pad is no line.
  const counts = [0, 0];
  const numbers = lines?.map((row) =>
    [row.left, row.right].map((cell, side) => (cell.kind === 'blank' ? undefined : ++counts[side])),
  );
  return (
    <div data-slot="diff-view" className="flex min-h-0 gap-3">
      <List aria-label="Changed files" className="w-48 shrink-0 overflow-auto">
        {files.map(({ path, change }) => (
          <ListRow
            key={path}
            title={<span className="break-all">{path}</span>}
            meta={change}
            trailing={false}
            selected={path === selectedFile}
            onClick={() => onSelectFile(path)}
          />
        ))}
      </List>
      <div className="min-w-0 flex-1 overflow-auto rounded-[8px] outline outline-1 -outline-offset-1 outline-line">
        {children}
        {lines ? (
          // One grid row per diff row keeps both sides aligned when a long line wraps.
          <div className="grid grid-cols-2 font-mono text-xs leading-4 text-foreground">
            {headers ? (
              <>
                <div className="border-b border-line px-2 py-1 font-sans font-medium">{headers.left}</div>
                <div className="border-b border-line px-2 py-1 font-sans font-medium">{headers.right}</div>
              </>
            ) : null}
            {lines.flatMap((row, index) =>
              [row.left, row.right].map((cell, side) => (
                <div
                  // biome-ignore lint/suspicious/noArrayIndexKey: a diff row has no identity beyond its position
                  key={`${index}:${side}`}
                  data-kind={cell.kind}
                  className={cn('flex min-h-4 min-w-0', fills[cell.kind])}
                >
                  {lineNumbers ? (
                    <span
                      data-slot="diff-line-number"
                      aria-hidden="true"
                      className="w-8 shrink-0 select-none pr-1 text-right"
                    >
                      {numbers?.[index]?.[side]}
                    </span>
                  ) : null}
                  <span aria-hidden={cell.kind === 'blank'} className="w-4 shrink-0 select-none text-center">
                    {gutters[cell.kind]}
                  </span>
                  <pre className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2">{cell.text}</pre>
                </div>
              )),
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
