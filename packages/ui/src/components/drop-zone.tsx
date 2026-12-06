import { type ReactNode, useId, useState } from 'react';
import { cn } from './cn.js';

/**
 * A file drop target that is also the file picker: radius 12, 1px dashed `line` outline on `bg-subtle`; a drag over it
 * turns it `bg-tint` with a solid outline.
 */
export function DropZone({
  onFiles,
  accept,
  multiple = true,
  children,
}: {
  onFiles: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [over, setOver] = useState(false);
  return (
    <label
      data-slot="drop-zone"
      htmlFor={id}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (event.dataTransfer.files.length > 0) onFiles(Array.from(event.dataTransfer.files));
      }}
      className={cn(
        'block cursor-pointer rounded-[12px] p-8 text-center outline outline-1 -outline-offset-1 outline-line transition-colors duration-[110ms] ease-linear has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus',
        over ? 'bg-tint' : 'bg-subtle outline-dashed',
      )}
    >
      {children}
      <input
        id={id}
        type="file"
        accept={accept}
        multiple={multiple}
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) onFiles(Array.from(event.target.files));
          // Lets the same file be picked again; this empties the live FileList, so it was copied above.
          event.target.value = '';
        }}
        className="sr-only"
      />
    </label>
  );
}

/** A 4px bar, track `bg-subtle`, fill `bg-primary`, announced as a progressbar named by `label`. */
export function Progress({ value, max = 100, label }: { value: number; max?: number; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      className="h-1 overflow-hidden rounded-full bg-subtle"
    >
      <div
        className="h-full bg-primary transition-[width] motion-reduce:transition-none"
        style={{ width: `${max > 0 ? (value / max) * 100 : 0}%` }}
      />
    </div>
  );
}
