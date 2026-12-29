import { LexicalComposerContext, useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { markdownShortcutPlugin, type RealmPlugin } from '@mdxeditor/editor';
import {
  $getSelection,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical';
import { type ComponentProps, type ComponentType, useMemo } from 'react';
import { inTypedAddress, startsWithAddress } from './markdown-fidelity/bare-address.js';

/**
 * Whether the mark just typed belongs to a bare address: the address holds the mark this one would pair with, or goes on
 * after the caret. A mark that opened in ordinary text still closes right after an address, as in
 * `**see www.example.com**`, and right before one, as in `**Sales team**john@example.com`.
 */
function $closesInAddress(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
  const node = selection.anchor.getNode();
  if (!$isTextNode(node)) return false;
  const text = node.getTextContent();
  const { offset } = selection.anchor;
  const closing = /(?:\*+|_+|`+)$/.exec(text.slice(0, offset))?.[0];
  if (!closing) return false;
  if (inTypedAddress(text, offset - 1, offset) && !startsWithAddress(text.slice(offset))) return true;
  // As the library pairs them: the longest mark first, with the nearest one before it on the line that no space follows.
  for (let mark = closing; mark; mark = mark.slice(1)) {
    for (let at: LexicalNode | null = node; at && !$isLineBreakNode(at); at = at.getPreviousSibling()) {
      if (!$isTextNode(at) || at.hasFormat('code')) continue;
      const content = at.getTextContent();
      const opening = (at === node ? content.slice(0, offset - closing.length) : content)
        .split(`${mark} `)
        .join(' '.repeat(mark.length + 1))
        .lastIndexOf(mark);
      if (opening >= 0) return inTypedAddress(content, opening);
    }
  }
  return false;
}

/** `target` with another `name`; everything else is its own. */
function withMember<T extends object, K extends keyof T>(target: T, name: K, member: T[K]): T {
  return new Proxy(target, {
    get(_target, key) {
      if (key === name) return member;
      const own: unknown = Reflect.get(target, key);
      return typeof own === 'function' ? own.bind(target) : own;
    },
  });
}

/** The library's shortcuts do all their work in an update listener, which is not called for a mark in an address. */
const outsideAddresses = (editor: LexicalEditor) =>
  withMember(editor, 'registerUpdateListener', (listener) =>
    editor.registerUpdateListener((update) => {
      if (!update.editorState.read($closesInAddress)) listener(update);
    }),
  );

function guarded(Shortcuts: ComponentType): ComponentType {
  return function GuardedShortcuts() {
    const [editor, context] = useLexicalComposerContext();
    const value = useMemo<ComponentProps<typeof LexicalComposerContext.Provider>['value']>(
      () => [outsideAddresses(editor), context],
      [editor, context],
    );
    return (
      <LexicalComposerContext.Provider value={value}>
        <Shortcuts />
      </LexicalComposerContext.Provider>
    );
  };
}

/**
 * The library's markdown shortcuts (`**bold**`, `# `, `- `) in the page, table cells and component bodies, but for marks
 * typed in a bare web or email address: those are characters of the address. A shortcut of the library has no way to
 * decline, so each place's shortcuts get an editor that does it for them.
 */
export function typingShortcutPlugin(): RealmPlugin {
  const library = markdownShortcutPlugin();
  return {
    ...library,
    init(realm) {
      library.init?.(
        withMember(realm, 'pubIn', (children: Record<symbol, ComponentType>) => {
          const entries = Object.getOwnPropertySymbols(children).map((place) => [place, guarded(children[place])]);
          realm.pubIn(Object.fromEntries(entries));
        }),
      );
    },
  };
}
