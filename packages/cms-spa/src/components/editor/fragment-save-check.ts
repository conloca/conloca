import {
  checkFragmentMdx,
  type FragmentMdxProblem,
  type FragmentPropSpec,
  type FragmentVocabulary,
  fragmentPropSpec,
} from '@conloca/mdx/render';
import { isJsxDescriptor, type MdxComponents } from '../../mdx-components-define.js';

/** The prop specs the save check reads from the editor's JSX descriptors. */
export function fragmentPropSpecs(descriptors: MdxComponents): Record<string, Record<string, FragmentPropSpec>> {
  return Object.fromEntries(
    descriptors
      .filter(isJsxDescriptor)
      .map((d) => [d.name, Object.fromEntries((d.props ?? []).map((p) => [p.name, fragmentPropSpec(p)]))]),
  );
}

/** Each descriptor's `disallow`, by component name, as the save check reads it. */
function fragmentDisallow(descriptors: MdxComponents): Record<string, readonly string[]> {
  return Object.fromEntries(
    descriptors.filter(isJsxDescriptor).flatMap((d) => (d.disallow ? [[d.name, d.disallow] as const] : [])),
  );
}

/** Why the site's renderer would refuse `mdx`, or why the site's components keep it out, or undefined when it may be saved. */
export function checkFragmentSave(
  mdx: string,
  vocabulary: FragmentVocabulary,
  descriptors: MdxComponents,
): FragmentMdxProblem | undefined {
  return checkFragmentMdx(
    mdx,
    new Set(Object.keys(vocabulary.components)),
    fragmentPropSpecs(descriptors),
    fragmentDisallow(descriptors),
  );
}
