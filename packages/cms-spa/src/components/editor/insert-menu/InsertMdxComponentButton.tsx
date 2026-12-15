import {
  IconButton,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  Plus01Icon,
} from '@conloca/ui';
import { readOnly$, useCellValue } from '@mdxeditor/editor';
import { Fragment, useRef } from 'react';
import type { MdxComponentDescriptor } from '../../../mdx-components.js';
import {
  BUILT_IN_INSERTS,
  dispatchInsert,
  useInsertPublishers,
  useRunBuiltIn,
  useSiteInserts,
  useTargetFor,
} from './insert-payload.js';
import { canInsert, insertKindOf, useInsertTarget } from './insert-placement.js';

interface DescriptorGroup {
  /** Group header label. Empty string for the ungrouped bucket. */
  category: string;
  descriptors: MdxComponentDescriptor[];
}

/**
 * Group descriptors by `insert.category`. Descriptors with an `insert` but no category land
 * in the leading ungrouped bucket so the menu still feels flat when no
 * host opts into grouping; ones with no `insert` at all (as discovered) go
 * under "Components" or "Patterns". Insertion order within a group is preserved so
 * hosts can hand-curate the visible ordering instead of inheriting alphabetical.
 */
function groupByCategory(descriptors: readonly MdxComponentDescriptor[]): DescriptorGroup[] {
  const groups = new Map<string, MdxComponentDescriptor[]>();
  for (const d of descriptors) {
    const category = d.insert ? (d.insert.category ?? '') : d.kind === 'snippet' ? 'Patterns' : 'Components';
    const bucket = groups.get(category);
    if (bucket) {
      bucket.push(d);
    } else {
      groups.set(category, [d]);
    }
  }
  // Stable order: ungrouped first (matches the previous flat behavior),
  // then categories in first-seen order.
  const result: DescriptorGroup[] = [];
  const ungrouped = groups.get('');
  if (ungrouped) result.push({ category: '', descriptors: ungrouped });
  for (const [category, items] of groups) {
    if (category === '') continue;
    result.push({ category, descriptors: items });
  }
  return result;
}

const ROW = 'h-auto min-h-8 flex-col items-start justify-center gap-0 py-1.5';

/**
 * The toolbar's one add menu, always shown: the editor's picture, table, divider line and code block on top, then the
 * site's components and snippets grouped by `insert.category`. A contents entry (`outline`) chosen inside one adds the
 * next one, right after it. A row that cannot go where it would land (a block in a table cell or a one-line body,
 * anything when read-only) is disabled.
 */
export function InsertMdxComponentButton() {
  const target = useInsertTarget();
  const readOnly = useCellValue(readOnly$);
  const publishers = useInsertPublishers(target);
  const runBuiltIn = useRunBuiltIn(target);
  const targetFor = useTargetFor(target);
  const groups = groupByCategory(useSiteInserts(target));
  // A row chosen puts focus where its insert goes (the text, or the picture picker, which takes it once it opens).
  const chosen = useRef(false);
  // Run as the popup goes. With nothing chosen (Escape), focus left on the gone menu goes back to the text, not to this
  // button; read-only, the text cannot take it, and it comes back here. Focus moved on stays: the menu being modal, only
  // a key press or code moves it, into the text or another field.
  const finalFocus = () => {
    const wasChosen = chosen.current;
    chosen.current = false;
    const active = document.activeElement;
    const lost = !active || active === document.body || !!active.closest('[data-editor-dropdown]');
    if (wasChosen || !lost) return false;
    return (!readOnly && target?.editor.getRootElement()) || true;
  };

  return (
    <MenuRoot>
      {/* A toolbar item: focus coming back here after an insert is not leaving a component body (see `bodySyncPlugin`). */}
      <MenuTrigger render={<IconButton data-toolbar-item icon={Plus01Icon} label="Insert" size="sm" />} />
      {/* Editor UI, so moving into it is not leaving the text. */}
      <MenuContent
        data-editor-dropdown="true"
        finalFocus={finalFocus}
        className="scrollbar-visible min-w-[14rem] max-h-[min(18rem,var(--available-height))] overflow-auto"
      >
        <MenuGroup>
          {BUILT_IN_INSERTS.map(({ key, label, kind }) => (
            <MenuItem
              key={key}
              disabled={!canInsert(kind, target, readOnly)}
              onClick={() => {
                chosen.current = true;
                runBuiltIn(key);
              }}
              className={ROW}
            >
              <span className="font-medium">{label}</span>
            </MenuItem>
          ))}
        </MenuGroup>
        {groups.map((group) => (
          <Fragment key={group.category || '__ungrouped__'}>
            <MenuSeparator />
            <MenuGroup>
              {group.category ? <MenuLabel>{group.category}</MenuLabel> : null}
              {group.descriptors.map((descriptor) => (
                <MenuItem
                  key={descriptor.name}
                  disabled={!canInsert(insertKindOf(descriptor), targetFor(descriptor.name), readOnly)}
                  onClick={() => {
                    chosen.current = true;
                    dispatchInsert(descriptor, publishers);
                  }}
                  className={ROW}
                >
                  <span className="font-medium">{descriptor.insert?.label ?? descriptor.name}</span>
                  {descriptor.insert?.description ? (
                    <span className="text-xs text-muted">{descriptor.insert.description}</span>
                  ) : null}
                </MenuItem>
              ))}
            </MenuGroup>
          </Fragment>
        ))}
      </MenuContent>
    </MenuRoot>
  );
}
