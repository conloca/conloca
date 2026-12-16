import type { FragmentVocabulary } from '@conloca/mdx/render';
import { createContext, useContext, useMemo } from 'react';
import { isJsxDescriptor, type MdxComponents, useMdxComponents } from '../../mdx-components.js';
import { useSiteRender } from '../../site-render.js';
import { checkDocumentSave } from './fragment-save-check.js';

/** Fragments and document pages use the site's runtime components rather than imported docs components. */
export const FragmentModeContext = createContext<boolean | 'document'>(false);

/**
 * The components an editor knows, as its parser reads them. A page gets every descriptor; a fragment gets the snippets
 * and the vocabulary's components, with a plain flow descriptor for each vocabulary component the registry does not
 * describe.
 */
export function offeredMdxComponents(
  descriptors: MdxComponents,
  vocabulary: FragmentVocabulary | undefined,
): MdxComponents {
  if (!vocabulary) return descriptors;
  const names = Object.keys(vocabulary.components);
  const kept = descriptors.filter((d) => !isJsxDescriptor(d) || names.includes(d.name));
  const described = new Set(descriptors.filter(isJsxDescriptor).map((d) => d.name));
  const synthesized = names
    .filter((name) => !described.has(name))
    .map((name) => ({ name, kind: 'flow' as const, hasChildren: true }));
  return [...kept, ...synthesized];
}

/** The components `name`'s descriptor keeps from going directly inside it; none without one. */
export function keptOutOf(descriptors: MdxComponents, name: string | null): readonly string[] {
  return descriptors.filter(isJsxDescriptor).find((d) => d.name === name)?.disallow ?? [];
}

/**
 * The components an editor offers to insert: those it knows, less, on a page, the vocabulary's components that have
 * no `import`. Only fragments render those, so a page could not.
 */
function insertableMdxComponents(
  descriptors: MdxComponents,
  fragment: boolean | 'document',
  vocabulary: FragmentVocabulary,
): MdxComponents {
  if (fragment) {
    const offered = offeredMdxComponents(descriptors, vocabulary);
    // A document keeps only the snippets its save check would keep: no imports, only the site's components.
    return fragment === 'document'
      ? offered.filter((d) => isJsxDescriptor(d) || !checkDocumentSave(d.content))
      : offered;
  }
  const fragmentOnly = Object.keys(vocabulary.components);
  return descriptors.filter((d) => !isJsxDescriptor(d) || d.import !== undefined || !fragmentOnly.includes(d.name));
}

/**
 * `insertableMdxComponents` for the editor this is rendered in. On a page that is less than the editor knows, so what
 * reads a block already in the document uses `offeredMdxComponents` instead.
 */
export function useInsertableMdxComponents(): MdxComponents {
  const fragment = useContext(FragmentModeContext);
  const descriptors = useMdxComponents();
  const { vocabulary } = useSiteRender();
  return useMemo(() => insertableMdxComponents(descriptors, fragment, vocabulary), [descriptors, fragment, vocabulary]);
}
