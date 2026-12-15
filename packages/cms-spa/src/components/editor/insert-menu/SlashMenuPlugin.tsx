import { menuContentClasses, menuItemClasses } from '@conloca/ui';
import { LexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  LexicalTypeaheadMenuPlugin,
  MenuOption,
  useBasicTypeaheadTriggerMatch,
} from '@lexical/react/LexicalTypeaheadMenuPlugin';
import { readOnly$, useCellValue } from '@mdxeditor/editor';
import { type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MdxComponentDescriptor } from '../../../mdx-components.js';
import { cn } from '../../../utils/cn.js';
import {
  BUILT_IN_INSERTS,
  type BuiltInKey,
  dispatchInsert,
  useInsertPublishers,
  useRunBuiltIn,
  useSiteInserts,
  useTargetFor,
} from './insert-payload.js';
import { canInsert, insertKindOf, insertTargetOf, useInsertSite } from './insert-placement.js';

/** One entry; a built-in is keyed by its `BuiltInKey`, so a site component named like one never clashes. */
class InsertOption extends MenuOption {
  constructor(
    readonly insert: BuiltInKey | MdxComponentDescriptor,
    readonly label: string,
    readonly description: string | undefined,
    /** What a query is matched against, lower-cased; the first two (name and label) rank an exact query first. */
    readonly words: readonly string[],
  ) {
    super(typeof insert === 'string' ? insert : insert.name);
  }
}

const builtInOption = ({ key, label }: (typeof BUILT_IN_INSERTS)[number]) =>
  new InsertOption(key, label, undefined, [label.toLowerCase()]);

function siteOption(descriptor: MdxComponentDescriptor): InsertOption {
  const { name, insert } = descriptor;
  const label = insert?.label ?? name;
  const words = [name, label, insert?.description ?? '', ...(insert?.keywords ?? [])];
  return new InsertOption(
    descriptor,
    label,
    insert?.description,
    words.map((w) => w.toLowerCase()),
  );
}

/**
 * Slash menu: the same entries as the toolbar's Insert, built-ins first, as one flat list (categories are ignored:
 * typeahead works better flat). Entries that cannot go where the caret is are left out rather than shown disabled.
 *
 * Triggers on `/` (via `useBasicTypeaheadTriggerMatch`). The query filters entries by name, label, description, and
 * keywords; an entry named exactly what the author typed goes first.
 */
export function SlashMenuPlugin() {
  // Read the Lexical context directly (not via useLexicalComposerContext) so
  // we can no-op on the first render pass before the LexicalProvider commits.
  // @mdxeditor's RichTextEditor mounts composerChildren$ as siblings of the
  // RichTextPlugin inside the LexicalProvider, but in some environments
  // (notably happy-dom-powered tests) the context value can read as null on
  // the very first render; the strict assertion in
  // useLexicalComposerContext would otherwise throw before we get a chance
  // to re-render with a populated context.
  const ctx = useContext(LexicalComposerContext);
  const editor = ctx?.[0] ?? null;
  const [queryString, setQueryString] = useState<string | null>(null);
  // Read only while this menu is open, in its own editor, where the caret is: every body and table cell has a menu,
  // which would otherwise read its target on each render.
  const target = insertTargetOf(queryString === null ? null : editor, useInsertSite());
  const readOnly = useCellValue(readOnly$);
  const inserts = useSiteInserts(target);
  const publishers = useInsertPublishers(target);
  const runBuiltIn = useRunBuiltIn(target);
  const targetFor = useTargetFor(target);

  const triggerFn = useBasicTypeaheadTriggerMatch('/', { minLength: 0, maxLength: 32 });

  const query = (queryString ?? '').toLowerCase();
  const matching = [
    ...BUILT_IN_INSERTS.filter((b) => canInsert(b.kind, target, readOnly)).map(builtInOption),
    ...inserts.filter((d) => canInsert(insertKindOf(d), targetFor(d.name), readOnly)).map(siteOption),
  ].filter((option) => option.words.join(' ').includes(query));
  // An entry named exactly what the author typed goes first; the rest keep their order.
  const exact = (option: InsertOption) => query !== '' && option.words.slice(0, 2).includes(query);
  const options = [...matching.filter(exact), ...matching.filter((option) => !exact(option))];

  const onSelectOption = (
    option: InsertOption,
    nodeToReplace: import('lexical').TextNode | null,
    closeMenu: () => void,
  ) => {
    if (!editor) return;
    const insert = () =>
      typeof option.insert === 'string' ? runBuiltIn(option.insert) : dispatchInsert(option.insert, publishers);
    // The typed `/query` goes first, and the insert starts once that edit is committed and the editor is out of its
    // update, as for the toolbar's. Placed while it was pending, an insert beside a line took a copy of the line with
    // the query still in it into its undo step, and one undo brought the hidden query back into the document.
    editor.update(() => nodeToReplace?.remove(), { onUpdate: () => queueMicrotask(insert) });
    closeMenu();
  };

  if (!editor) return null;

  return (
    <LexicalTypeaheadMenuPlugin<InsertOption>
      onQueryChange={setQueryString}
      onSelectOption={onSelectOption}
      triggerFn={triggerFn}
      options={options}
      menuRenderFn={(
        anchorElementRef,
        { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex, options: opts },
      ) => {
        const anchor = anchorElementRef.current;
        if (!anchor || opts.length === 0) return null;
        // Drawn with the kit's menu tokens: semantic classes mapping to CSS vars the host site's Tailwind never
        // generates, so the site's injected CSS around the caret cannot collide with them.
        return createPortal(
          <SlashMenuList anchor={anchor} optionCount={opts.length}>
            {opts.map((opt, index) => {
              const isSelected = selectedIndex === index;
              return (
                <button
                  type="button"
                  key={opt.key}
                  ref={(el) => opt.setRefElement(el)}
                  role="option"
                  aria-selected={isSelected}
                  data-highlighted={isSelected ? '' : undefined}
                  className={cn(menuItemClasses, 'h-auto w-full flex-col items-start gap-0 py-1.5 text-left')}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    selectOptionAndCleanUp(opt);
                  }}
                  // A pointer that moves takes the highlight; rows scrolling under a resting one (no movement) do not.
                  onMouseMove={(event) => {
                    if ((event.movementX || event.movementY) && !isSelected) setHighlightedIndex(index);
                  }}
                >
                  <div className="font-medium">{opt.label}</div>
                  {opt.description ? <div className="text-[0.75rem] text-muted">{opt.description}</div> : null}
                </button>
              );
            })}
          </SlashMenuList>,
          anchor,
        );
      }}
    />
  );
}

/** The tallest the menu gets (Tailwind's `max-h-72`); longer lists scroll inside it. */
const MENU_MAX_HEIGHT = 288;
/** Room kept between the menu and the caret, and between the menu and the viewport's edges. */
const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;

interface MenuPlacement {
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
}

/**
 * Where the menu fits: under the caret, or above it when there is more room there, never past the editor's viewport.
 * Lexical flips its menu only within the editor's own element, a few lines tall in a component's body, so a menu under
 * a body near the bottom of the screen ran past it.
 */
function placeMenu(anchor: HTMLElement, menu: HTMLElement): MenuPlacement {
  const doc = anchor.ownerDocument;
  const view = doc.defaultView ?? window;
  const selection = doc.getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).getBoundingClientRect() : null;
  // Lexical's anchor sits a line under the caret; it stands in only when the caret has no box.
  const caret = range && range.height > 0 ? range : anchor.getBoundingClientRect();
  const below = view.innerHeight - caret.bottom - MENU_GAP - VIEWPORT_MARGIN;
  const above = caret.top - MENU_GAP - VIEWPORT_MARGIN;
  const wanted = Math.min(menu.scrollHeight, MENU_MAX_HEIGHT);
  const left = Math.max(VIEWPORT_MARGIN, Math.min(caret.left, view.innerWidth - menu.offsetWidth - VIEWPORT_MARGIN));
  if (below >= wanted || below >= above) {
    return { top: caret.bottom + MENU_GAP, left, maxHeight: Math.min(MENU_MAX_HEIGHT, below) };
  }
  return { bottom: view.innerHeight - caret.top + MENU_GAP, left, maxHeight: Math.min(MENU_MAX_HEIGHT, above) };
}

interface SlashMenuListProps {
  anchor: HTMLElement;
  optionCount: number;
  children: ReactNode;
}

/**
 * The menu, fixed beside the caret and kept there while anything scrolls or the window resizes. It sits in a plain
 * wrapper because Lexical writes the style of its anchor's first child.
 */
function SlashMenuList({ anchor, optionCount, children }: SlashMenuListProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different number of options changes the menu's height.
  useLayoutEffect(() => {
    const doc = anchor.ownerDocument;
    const view = doc.defaultView ?? window;
    const place = () => {
      if (menuRef.current) setPlacement(placeMenu(anchor, menuRef.current));
    };
    place();
    view.addEventListener('resize', place);
    doc.addEventListener('scroll', place, { capture: true, passive: true });
    return () => {
      view.removeEventListener('resize', place);
      doc.removeEventListener('scroll', place, { capture: true });
    };
  }, [anchor, optionCount]);
  return (
    <div>
      <div
        ref={menuRef}
        role="listbox"
        className={cn(menuContentClasses, 'scrollbar-visible overflow-auto')}
        // Hidden at the top left for the first measurement, before the layout effect places it.
        style={{ position: 'fixed', ...(placement ?? { top: 0, left: 0, visibility: 'hidden' }) }}
        data-slash-menu
      >
        {children}
      </div>
    </div>
  );
}
