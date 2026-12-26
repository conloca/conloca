import type { FieldConflict, JsonValue } from '@conloca/content-api';
import { Button, ChoiceRow, RadioGroup } from '@conloca/ui';
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { useUnsavedWork } from '../../unsaved-work.js';
import { cn } from '../../utils/cn.js';
import { Input } from '../ui/index.js';
import type { ConflictLabel } from './conflict-label.js';

/** What a person decided: keep their value, take the other one, or settle on a value they typed. */
export type ConflictChoice = 'mine' | 'theirs' | { kind: 'value'; value: JsonValue };

export interface FieldConflictPickerProps {
  conflict: FieldConflict;
  label: ConflictLabel;
  /** Where the other value came from, for example `from GitHub`. */
  sourceLabel: string;
  /** Who wrote the other value; without it the other value is "theirs". */
  theirsBy?: string;
  /** How long ago the other value arrived, for example `2 hours ago`. */
  age?: string;
  /** A choice is being sent: every button is disabled until it settles. */
  pending?: boolean;
  /** The field's block was removed: only `Yours` can settle it. */
  mineOnly?: boolean;
  /** Off where the field itself is beside the picker, with its own control to type another value in. */
  editable?: boolean;
  onPick: (choice: ConflictChoice) => void;
}

/** The string leaves of a value, in order. */
function leaves(value: JsonValue): string[] {
  if (value === null) return [];
  if (Array.isArray(value)) return value.flatMap(leaves);
  if (typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [String(value)];
}

/** One value as a person reads it: text, a list of its items, or an object's text joined with `·`; never JSON. */
function ConflictValue({ value }: { value: JsonValue | undefined }) {
  if (value === undefined) return <span className="italic">(deleted)</span>;
  if (leaves(value).join('') === '') return <span className="italic">(empty)</span>;
  if (Array.isArray(value)) {
    return (
      <ul className={cn('list-disc pl-5')}>
        {value.map((item, index) => (
          // Items of an id-less list have nothing steadier than their place.
          // biome-ignore lint/suspicious/noArrayIndexKey: the list is read-only and never reordered here.
          <li key={index} className={cn('line-clamp-3')}>
            {leaves(item).join(' · ')}
          </li>
        ))}
      </ul>
    );
  }
  return <span className={cn('line-clamp-3')}>{leaves(value).join(' · ')}</span>;
}

/**
 * One field two people changed differently. The person keeps theirs, takes the other value or types a new one; nothing
 * settles before they choose. A file a git rule keeps back has no choice here: a developer has to change the setting.
 */
export function FieldConflictPicker({
  conflict,
  label,
  sourceLabel,
  theirsBy,
  age,
  pending = false,
  mineOnly = false,
  editable = true,
  onPick,
}: FieldConflictPickerProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const inputId = useId();
  const name = `${label.field}${label.component === null ? '' : ` on ${label.component}`}, ${sourceLabel}`;
  const theirs = conflict.theirs;
  useUnsavedWork(draft !== null && draft !== theirs, true);
  // The other side by its source ("from GitHub" reads "GitHub"), or by who wrote it.
  const theirsTitle = theirsBy ?? sourceLabel.replace(/^from (.)/, (_, first: string) => first.toUpperCase());
  const [choice, setChoice] = useState<'mine' | 'theirs' | null>(null);

  const closeEdit = () => {
    setDraft(null);
    // The box takes focus with it when it closes; hand it back to the button that opened it.
    requestAnimationFrame(() => editButton.current?.focus());
  };
  const onEditKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeEdit();
  };

  return (
    <fieldset
      aria-label={name}
      aria-busy={pending ? 'true' : undefined}
      className={cn('flex flex-col gap-2 rounded-md border border-line bg-panel p-3 text-sm')}
    >
      <p className={cn('font-medium text-grey-01 dark:text-grey-12')}>
        {name}
        {age === undefined ? null : (
          <span className={cn('ml-1 font-normal text-grey-04 dark:text-grey-07')}>{age}</span>
        )}
      </p>
      {conflict.anchor.startsWith('lfs:') ? (
        <p>Ask your developer: this file needs a git setting before it can ship.</p>
      ) : (
        <>
          {/* Side by side, so the two values read against each other; nothing settles before Save choice. */}
          <RadioGroup
            aria-label={`Value for ${label.field}`}
            value={choice}
            onValueChange={(value) => setChoice(value === 'theirs' ? 'theirs' : 'mine')}
            disabled={pending}
            className={cn('grid grid-cols-2 gap-2')}
          >
            <ChoiceRow value="mine" title="Yours" meta={<ConflictValue value={conflict.ours} />} />
            <ChoiceRow value="theirs" title={theirsTitle} meta={<ConflictValue value={theirs} />} disabled={mineOnly} />
          </RadioGroup>
          {draft === null ? (
            <div className={cn('flex flex-wrap gap-2')}>
              <Button
                size="sm"
                variant="secondary"
                disabled={pending || choice === null || (mineOnly && choice === 'theirs')}
                focusableWhenDisabled={pending}
                onClick={() => choice && onPick(choice)}
              >
                Save choice
              </Button>
              {editable && typeof theirs === 'string' ? (
                <Button
                  ref={editButton}
                  size="sm"
                  variant="ghost"
                  disabled={pending || mineOnly}
                  onClick={() => setDraft(theirs)}
                >
                  Edit
                </Button>
              ) : null}
            </div>
          ) : (
            <div className={cn('flex flex-col gap-2')}>
              <label htmlFor={inputId} className={cn('font-medium')}>
                New value for {label.field}
              </label>
              <Input
                id={inputId}
                size="sm"
                value={draft}
                autoFocus
                disabled={pending}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onEditKey}
              />
              <div className={cn('flex gap-2')}>
                <Button
                  size="sm"
                  disabled={pending}
                  focusableWhenDisabled={pending}
                  onClick={() => onPick({ kind: 'value', value: draft })}
                >
                  Save value
                </Button>
                <Button size="sm" variant="ghost" disabled={pending} onClick={closeEdit}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
