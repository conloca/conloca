import type { DraftRequest } from '@conloca/mdx';
import type { JsonValue } from '@conloca/mdx/render';
import { Checkbox, Combobox, Select, Trash01Icon } from '@conloca/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shiftedOffset } from '../../live/markdown-binding.js';
import { containsMarkdownMarkers, type MdxComponentProp } from '../../mdx-components.js';
import { draftsChanged, getSelectedBlock, isLiveEditing, trackDraft, useSelectedBlock } from '../../selected-block.js';
import { HintForm } from '../forms/HintForm.js';
import { normalizeFieldValue, propFieldHint } from './prop-field-hint.js';

/**
 * Above this many options, swap the native `<select>` for the
 * searchable combobox. Native selects are great up to ~20 entries
 * (scroll + arrow keys are enough); beyond that, finding a value
 * means scrolling through a wall of text. Starlight's `<Icon>` ships
 * ~270 options — comfortably past this threshold.
 */
const SEARCHABLE_THRESHOLD = 20;

/**
 * Fixed-position right-side panel showing prop fields for the
 * currently-selected MDX JSX block (Aside, Card, etc).
 *
 * Reads the selected block from the shared registry — `GenericBlock`
 * publishes itself there on selection. The block's descriptor drives
 * which form fields render; changes go back through the descriptor's
 * bound `onPropChange` closure, which routes through the block's own
 * `useMdastNodeUpdater` so the edit lands on the right mdast node.
 *
 * Renders nothing when no block is selected. The author still sees a
 * clean content surface and can type freely; the panel only shows up
 * when there's something to edit.
 */
export function JsxPropsPanel() {
  const selected = useSelectedBlock();

  if (!selected) {
    return (
      <aside className="conloca-jsx-props-panel conloca-jsx-props-panel--empty">
        <p className="conloca-jsx-props-panel__hint">Select a component to edit its props.</p>
      </aside>
    );
  }

  const { descriptor, attrs, onRemove } = selected;
  const props = descriptor.props?.filter((prop) => !prop.hidden) ?? [];
  // The name authors see in the menus, not the tag in the file.
  const title = descriptor.insert?.label ?? descriptor.name;

  return (
    <aside className="conloca-jsx-props-panel">
      <header className="conloca-jsx-props-panel__header">
        <h3 className="conloca-jsx-props-panel__title">{title}</h3>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${title}`}
          className="conloca-jsx-props-panel__remove"
        >
          <Trash01Icon size={14} aria-hidden /> Remove
        </button>
      </header>
      {props.length > 0 ? (
        <div className="conloca-jsx-props-panel__fields">
          {props.map((prop) => (
            <PropField
              key={prop.name}
              prop={prop}
              rawValue={attrs[prop.name]}
              // The selection now, which a key typed before the panel re-renders must reach (one held once its block went).
              onChange={(next) => (getSelectedBlock() ?? selected).onPropChange(prop.name, next)}
              onLeave={(next, visit) => {
                const block = getSelectedBlock() ?? selected;
                // Focus left for another block, which a press there selected first: what was typed is not for that one.
                if (block.key === selected.key) (block.onFieldLeft ?? block.onPropChange)(prop.name, next, visit);
              }}
            />
          ))}
        </div>
      ) : (
        <p className="conloca-jsx-props-panel__hint">No editable props.</p>
      )}
    </aside>
  );
}

interface PropFieldProps {
  prop: MdxComponentProp;
  /** Current value as decoded from mdast — string for `prop="..."`,
   * boolean for shorthand `<X prop />` or `prop={true}`, number for
   * `prop={42}`, etc. May be `undefined` if the attribute isn't set. */
  rawValue: unknown;
  /** Apply a prop change. The block's bound handler accepts the full
   * value-type union; see `selected-block.ts` for the contract. */
  onChange: (value: JsonValue | null | undefined) => void;
  /** The author left a text field after typing in it, or the window lost focus; see `SelectedBlock.onFieldLeft`. */
  onLeave: (value: string, visit: symbol) => void;
}

/**
 * One field in the side panel, type-discriminated by `prop.type`:
 *
 *   - `string`  with options → `<select>`
 *   - `string`  without options → `<input type="text">`
 *   - `boolean` → `Checkbox`
 *   - `number`  → `<input type="number">`
 *
 * While co-editing, every field writes as it is typed (see `useWrittenDraft`), so teammates see it and no way out of the
 * page drops it. Otherwise text and number inputs write once the field is left or on Enter, one undo step per visit;
 * checkboxes and selects write at once, their interactions being discrete. Leaving a text field after typing in it
 * goes to `onLeave`, which writes what follows from the whole value too (an outline anchor from a contents label).
 */
function PropField({ prop, rawValue, onChange, onLeave }: PropFieldProps) {
  const display = prop.label ?? prop.name;
  const help = prop.help;

  if (prop.type === 'boolean') {
    // Truthy attrs.value (boolean shorthand, the string "true", an
    // expression that evaluated to true) all → checked. Anything
    // else → unchecked. Commit sends `true` for checked, `null` for
    // unchecked — `writeAttribute` then encodes shorthand or removes
    // the attribute entirely.
    const checked = rawValue === true || rawValue === 'true';
    return (
      <div
        className="conloca-jsx-props-panel__field conloca-jsx-props-panel__field--inline"
        data-conloca-panel-prop={prop.name}
      >
        <Checkbox
          checked={checked}
          onChange={(e) => onChange(e.target.checked ? true : null)}
          aria-label={display}
          className="conloca-jsx-props-panel__label"
          label={
            <span>
              {display}
              {prop.required && <em aria-hidden> *</em>}
            </span>
          }
        />
        {help && <small className="conloca-jsx-props-panel__help">{help}</small>}
      </div>
    );
  }

  if (prop.type === 'number') {
    return (
      <div className="conloca-jsx-props-panel__field" data-conloca-panel-prop={prop.name}>
        <span className="conloca-jsx-props-panel__label">
          {display}
          {prop.required && <em aria-hidden> *</em>}
        </span>
        <NumberInput
          value={typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' ? Number(rawValue) : undefined}
          onCommit={(next) => onChange(next)}
          ariaLabel={display}
        />
        {help && <small className="conloca-jsx-props-panel__help">{help}</small>}
      </div>
    );
  }

  if (prop.type === 'list' || prop.type === 'object') {
    return <StructuredField prop={prop} rawValue={rawValue} onChange={onChange} />;
  }

  // String (default). With options → select; without → text input.
  const stringValue = typeof rawValue === 'string' ? rawValue : rawValue == null ? '' : String(rawValue);
  // Mirror the inline-prop wiring's bail rule (see `containsMarkdownMarkers`
  // in mdx-components). When the current value carries markdown, the
  // SSR'd preview can't be edited in place — plaintext-only would strip
  // the formatting — so the author edits here instead. The hint tells
  // them why the inline affordance isn't lighting up for this prop.
  const isMarkdown = containsMarkdownMarkers(stringValue);
  return (
    <div className="conloca-jsx-props-panel__field" data-conloca-panel-prop={prop.name}>
      <span className="conloca-jsx-props-panel__label">
        {display}
        {prop.required && <em aria-hidden> *</em>}
      </span>
      {prop.options && prop.options.length > 0 ? (
        prop.options.length > SEARCHABLE_THRESHOLD ? (
          <Combobox
            options={prop.options}
            value={stringValue}
            onValueChange={(next) => onChange(next ?? '')}
            placeholder={display}
            aria-label={display}
          />
        ) : (
          <Select size="sm" value={stringValue} onChange={(e) => onChange(e.target.value)} aria-label={display}>
            <option value="">—</option>
            {prop.options.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>
        )
      ) : (
        <TextInput
          value={stringValue}
          onCommit={(next) => onChange(next)}
          onLeave={onLeave}
          placeholder={display}
          ariaLabel={display}
        />
      )}
      {isMarkdown && (
        <small className="conloca-jsx-props-panel__help conloca-jsx-props-panel__help--md">
          Contains markdown — edit here, not inline.
        </small>
      )}
      {help && <small className="conloca-jsx-props-panel__help">{help}</small>}
    </div>
  );
}

/** A text field's value and caret before a value from elsewhere replaces it. */
interface KeptCaret {
  field: HTMLInputElement | HTMLTextAreaElement;
  value: string;
  at: number;
}

/**
 * A field's draft. While co-editing it is written as it is typed; otherwise `commit` writes it, once the field is left.
 * `shownKey` identifies the value the block shows; `keyOf` gives the key a draft writes as, or `undefined` for a draft
 * that is not a value yet. The block shows a write a render later, after the next key may be in the draft: such an echo
 * leaves the draft alone, any other value shown (a teammate's, an undo) replaces it, the caret of the text field typed
 * in staying by the text around it. `revert` puts back the value the field had when focused, or last committed.
 * `leave` hands the draft to `onLeave` once the author is done with a field typed in this visit, co-edited or not;
 * `windowBlur` hands it over for now, with the visit going on.
 */
function useWrittenDraft<D>(
  shown: D,
  shownKey: string,
  keyOf: (draft: D) => string | undefined,
  write: (draft: D) => void,
  onLeave?: (draft: D, visit: symbol) => void,
) {
  const [draft, setDraft] = useState(shown);
  const sent = useRef<string[]>([]);
  // Only a real edit commits: tabbing or clicking through the field leaves the value alone.
  const edited = useRef(false);
  // Typed in since the field was focused: only then does leaving it write.
  const typedThisVisit = useRef(false);
  // The window lost focus during this visit, the field keeping it: the focus it gets back goes on with the visit.
  const windowBlurred = useRef(false);
  // This visit, as `onLeave` is told it: what a window blur handed over may be made again as the same visit ends.
  const visit = useRef(Symbol('field visit'));
  const latest = useRef(shown);
  latest.current = shown;
  const atFocus = useRef(shown);
  const caret = useRef<KeptCaret | null>(null);
  // An input method's text is not the value until its composition ends: nothing is written or replaced before.
  const composing = useRef(false);
  const typed = useRef(shown);
  useEffect(() => {
    // The last of equal keys: with echoes coalesced, an earlier one would leave later sends queued as echoes.
    const echo = sent.current.lastIndexOf(shownKey);
    if (echo >= 0) {
      sent.current.splice(0, echo + 1);
      return;
    }
    // A value from elsewhere would end the composition; the composed text, written once it ends, goes over it.
    if (composing.current) return;
    sent.current = [];
    // The value typed is gone from the field: leaving it has nothing of the author's to write.
    edited.current = false;
    typedThisVisit.current = false;
    const field = document.activeElement;
    if (
      isLiveEditing() &&
      (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
      field.selectionStart !== null
    )
      caret.current = { field, value: field.value, at: field.selectionStart };
    typed.current = latest.current;
    setDraft(latest.current);
  }, [shownKey]);
  // Setting a field's value puts its caret at the end.
  useLayoutEffect(() => {
    const kept = caret.current;
    caret.current = null;
    if (!kept || document.activeElement !== kept.field || kept.field.value === kept.value) return;
    const at = shiftedOffset(kept.value, kept.field.value, kept.at);
    kept.field.setSelectionRange(at, at);
  });
  // Records `value` as written, so its echo leaves the draft alone; false for what the field last wrote or shows.
  const record = (value: D) => {
    const key = keyOf(value);
    if (key === undefined || key === (sent.current[sent.current.length - 1] ?? shownKey)) return false;
    sent.current.push(key);
    return true;
  };
  const send = (value: D) => {
    if (record(value)) write(value);
  };
  const change = (next: D) => {
    setDraft(next);
    typed.current = next;
    typedThisVisit.current = true;
    if (!isLiveEditing()) edited.current = true;
    else if (!composing.current) send(next);
  };
  const commit = (value: D = draft) => {
    if (!edited.current) return;
    edited.current = false;
    atFocus.current = value;
    send(value);
  };
  const windowBlur = () => {
    windowBlurred.current = true;
    if (!typedThisVisit.current) return;
    edited.current = false;
    atFocus.current = draft;
    if (record(draft) || isLiveEditing()) onLeave?.(draft, visit.current);
  };
  // Not left yet, the field writes as it does when the window loses focus: the visit goes on.
  const writeHeld = useRef((_request: DraftRequest): boolean => false);
  writeHeld.current = (request) => {
    const key = keyOf(draft);
    if (!edited.current || key === undefined || key === shownKey) return false;
    if (request === 'check') return true;
    if (onLeave) windowBlur();
    else commit();
    return true;
  };
  useEffect(() => trackDraft((request) => writeHeld.current(request)), []);
  return {
    draft,
    change,
    commit,
    /** The window lost focus, the field keeping it (as a click on Save around the editor's frame does): what is typed
     * goes to `onLeave` with what follows from it, to be saved or published as it is, and the visit goes on. */
    windowBlur,
    /** The author is done with the field (Enter, or focus moved on). Writes at once, inside that event: a co-edited
     * field's undo step closes as focus leaves. */
    leave: () => {
      windowBlurred.current = false;
      const ended = visit.current;
      visit.current = Symbol('field visit');
      if (!typedThisVisit.current) return;
      typedThisVisit.current = false;
      edited.current = false;
      atFocus.current = draft;
      // Co-edited, every key is written already and `onLeave` adds what follows; otherwise an unchanged value is no
      // edit, as for `commit`. Recorded, its echo leaves a key typed meanwhile (after Enter) in the draft.
      if (record(draft) || isLiveEditing()) onLeave?.(draft, ended);
    },
    focus: () => {
      // Focus back from another window: the same visit.
      if (windowBlurred.current) return;
      atFocus.current = draft;
      typedThisVisit.current = false;
    },
    revert: () => {
      change(atFocus.current);
      draftsChanged();
    },
    /** Props for the element holding the field(s), to write an input method's text once its composition ends. */
    composition: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: () => {
        composing.current = false;
        if (isLiveEditing()) send(typed.current);
      },
    },
  };
}

/** A list or object prop as `HintForm` fields, never JSON text. */
function StructuredField({ prop, rawValue, onChange }: Omit<PropFieldProps, 'onLeave'>) {
  const container = useRef<HTMLFieldSetElement>(null);
  // A cleared object removes the attribute; an empty list stays `[]`.
  const written = (normalized: JsonValue) =>
    prop.type === 'object' && Object.keys(normalized ?? {}).length === 0 ? null : normalized;
  const { draft, change, commit, composition } = useWrittenDraft<unknown>(
    rawValue,
    JSON.stringify(rawValue ?? null),
    (value) => JSON.stringify(written(normalizeFieldValue(prop, value))),
    (value) => onChange(written(normalizeFieldValue(prop, value))),
  );

  // shortcut: checks only the top-level shape; a nested mismatch is still edited, upgrade if that shows up.
  const editable =
    rawValue === undefined ||
    (prop.type === 'list'
      ? Array.isArray(rawValue)
      : rawValue !== null && typeof rawValue === 'object' && !Array.isArray(rawValue));
  if (!editable) {
    return (
      <div className="conloca-jsx-props-panel__field">
        <span className="conloca-jsx-props-panel__label">{prop.label ?? prop.name}</span>
        <small className="conloca-jsx-props-panel__help">
          This value is code, not data, so it is not published; fix it in source mode.
        </small>
      </div>
    );
  }

  return (
    <fieldset
      ref={container}
      aria-label={prop.label ?? prop.name}
      data-conloca-panel-prop={prop.name}
      className="conloca-jsx-props-panel__field m-0 min-w-0 border-0 p-0"
      {...composition}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node && container.current?.contains(e.relatedTarget))) commit();
      }}
    >
      <HintForm
        hints={{ [prop.name]: propFieldHint(prop) }}
        values={{ [prop.name]: draft }}
        onChange={(values) => {
          const next = values[prop.name];
          change(next);
          // Typing commits on blur; any other control (Add item, Remove, switch, select) commits now.
          // A list length change is always discrete: Safari does not focus a clicked button.
          const lengthChanged = Array.isArray(next) && (!Array.isArray(draft) || next.length !== draft.length);
          const active = document.activeElement;
          const typing =
            active instanceof HTMLTextAreaElement ||
            (active instanceof HTMLInputElement && active.type !== 'checkbox' && active.type !== 'radio');
          if (lengthChanged || !(typing && container.current?.contains(active))) commit(next);
        }}
      />
    </fieldset>
  );
}

/**
 * Text input. Enter, or focus moving on, hands the value as typed to `onLeave`; the window losing focus (the field keeps
 * it) hands it over too, in a visit that goes on, the author not being done yet. Escape puts back the value it had when
 * focused, or last handed over.
 */
function TextInput({
  value,
  onCommit,
  onLeave,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onCommit: (value: string) => void;
  onLeave: (value: string, visit: symbol) => void;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const field = useWrittenDraft(value, value, (draft) => draft, onCommit, onLeave);
  // Closing or leaving the page with the field focused fires no blur: the field is left all the same, while its writes
  // can still go out (it does nothing unless typed in).
  const leaveField = useRef(field.leave);
  leaveField.current = field.leave;
  useEffect(() => {
    const leave = () => leaveField.current();
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, []);
  return (
    <input
      type="text"
      value={field.draft}
      onChange={(e) => field.change(e.target.value)}
      onFocus={field.focus}
      onBlur={(e) =>
        e.currentTarget.ownerDocument.activeElement === e.currentTarget ? field.windowBlur() : field.leave()
      }
      {...field.composition}
      onKeyDown={(e) => {
        // Keys that pick or cancel an input method's text are its own (229: Safari's Enter that ends a composition).
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          field.leave();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          field.revert();
        }
      }}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}

/** Number input; empty removes the attribute, and a draft that is not a number yet writes nothing. */
function NumberInput({
  value,
  onCommit,
  ariaLabel,
}: {
  value: number | undefined;
  onCommit: (value: number | null) => void;
  ariaLabel?: string;
}) {
  const initial = value == null || Number.isNaN(value) ? '' : String(value);
  const field = useWrittenDraft(
    initial,
    initial,
    (draft) => (draft === '' ? '' : Number.isFinite(Number(draft)) ? String(Number(draft)) : undefined),
    (draft) => onCommit(draft === '' ? null : Number(draft)),
  );
  return (
    <input
      type="number"
      value={field.draft}
      onChange={(e) => field.change(e.target.value)}
      onFocus={field.focus}
      onBlur={() => field.commit()}
      {...field.composition}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          field.commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          field.revert();
        }
      }}
      aria-label={ariaLabel}
    />
  );
}
