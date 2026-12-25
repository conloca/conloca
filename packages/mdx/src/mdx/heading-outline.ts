import type { MDXHeading } from '@conloca/content-api';
import GithubSlugger from 'github-slugger';
import type { Root, RootContent } from 'mdast';
import { componentPropValue } from './component-props.js';
import { idFor } from './outline-id.js';
import { type FragmentOutlineProps, isFragmentComponentName } from './vocabulary.js';

/**
 * One heading of a fragment: the anchor target and the contents entry. Aliased
 * from the content API's own type rather than restated, so the shape hosts
 * exchange and the shape this pass produces cannot drift.
 */
export type FragmentHeading = MDXHeading;

/** One component the site's vocabulary declares a contents entry, with the anchor id and text read from its props. */
export interface FragmentOutlineComponent {
  component: string;
  id: string;
  text: string;
}

interface OutlineFrame {
  name: string;
  at: number;
}

type OutlineTarget = ({ kind: 'heading' } & FragmentHeading) | ({ kind: 'component' } & FragmentOutlineComponent);

/** Source offsets belong to this fragment only. Ancestors run from the outermost wrapper to the innermost. */
export type FragmentOutlineEntry = OutlineTarget & { at: number; ancestors: readonly OutlineFrame[] };

const wrappers = new Map<RootContent['type'], string>([
  ['blockquote', 'blockquote'],
  ['delete', 'del'],
  ['emphasis', 'em'],
  ['link', 'a'],
  ['linkReference', 'a'],
  ['listItem', 'li'],
  ['paragraph', 'p'],
  ['strong', 'strong'],
  ['table', 'table'],
  ['tableRow', 'tr'],
]);

// Inline JSX can share a Setext heading's start or an ATX heading's end.
function sourceRange(position: Root['position']): string | undefined {
  const start = position?.start.offset;
  const end = position?.end.offset;
  return start === undefined || end === undefined ? undefined : `${start}:${end}`;
}

/** Only rendered targets get entries, but even an omitted wrapper belongs to the source path. */
function sourceOrder(root: Root, targets: Map<string, OutlineTarget>): FragmentOutlineEntry[] {
  const entries: FragmentOutlineEntry[] = [];
  const ancestors: OutlineFrame[] = [];
  function visit(node: RootContent, header = false) {
    if (!('children' in node)) return;
    const at = node.position?.start.offset;
    const depth = ancestors.length;
    if (at !== undefined) {
      let name: string | null | undefined;
      if (node.type === 'heading' || node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
        const range = sourceRange(node.position);
        const target = range && targets.get(range);
        if (target) entries.push({ ...target, at, ancestors: [...ancestors] });
        name = node.type === 'heading' ? `h${node.depth}` : node.name;
      } else if (node.type === 'list') name = node.ordered ? 'ol' : 'ul';
      else if (node.type === 'tableCell') name = header ? 'th' : 'td';
      else name = wrappers.get(node.type);
      if (name) ancestors.push({ name, at });
    }
    if (node.type === 'table') {
      // The header and body start at their first authored row.
      for (const [index, row] of node.children.entries()) {
        const start = row.position?.start.offset;
        if (index === 1) ancestors.pop();
        if (index < 2 && start !== undefined) ancestors.push({ name: index ? 'tbody' : 'thead', at: start });
        visit(row, index === 0);
      }
    } else {
      for (const child of node.children) visit(child, header);
    }
    ancestors.length = depth;
  }
  for (const child of root.children) visit(child);
  return entries;
}

/**
 * A heading node in either shape this pipeline produces: a plain hast element,
 * or the mdxJsx node `remarkRehype`'s `passThrough` list preserves for a
 * heading the author wrote as literal JSX.
 */
type OutlineScalar = string | number | boolean | null | undefined;

interface OutlineAttribute {
  type?: string;
  name?: string | null;
  value?: string | null | object;
}

interface OutlineProperties {
  id?: OutlineScalar | readonly OutlineScalar[];
}

export interface OutlineTree {
  type: string;
  position?: Root['position'];
  children?: OutlineTree[];
  value?: string;
  tagName?: string;
  name?: string | null;
  properties?: OutlineProperties;
  attributes?: OutlineAttribute[];
}

interface HeadingNode {
  node: OutlineTree;
  depth: number;
  jsx: boolean;
}

const HEADING_NAME = /^h([1-6])$/;

function headingOf(node: OutlineTree): HeadingNode | null {
  const type = node.type;
  const name = type === 'element' ? node.tagName : node.name;
  if (typeof name !== 'string') return null;
  const match = HEADING_NAME.exec(name);
  if (!match) return null;
  if (type !== 'element' && type !== 'mdxJsxFlowElement' && type !== 'mdxJsxTextElement') return null;
  return { node, depth: Number(match[1]), jsx: type !== 'element' };
}

function walk(node: OutlineTree, visit: (node: OutlineTree) => void): void {
  visit(node);
  if (node.children) for (const child of node.children) walk(child, visit);
}

/** Visible text of a heading, with `**bold**`, `` `code` `` and the like flattened away. */
function textOf(node: OutlineTree): string {
  let text = '';
  walk(node, (child) => {
    if (child.type === 'text' && typeof child.value === 'string') text += child.value;
  });
  return text.trim().replace(/\s+/g, ' ');
}

function existingIdOf(heading: HeadingNode): string | undefined {
  if (!heading.jsx) {
    const id = heading.node.properties?.id;
    if (typeof id === 'string' && id !== '') return id;
    return undefined;
  }
  const attributes = heading.node.attributes;
  if (!Array.isArray(attributes)) return undefined;
  for (const attribute of attributes) {
    if (attribute.name === 'id' && typeof attribute.value === 'string' && attribute.value !== '') {
      return attribute.value;
    }
  }
  return undefined;
}

function setIdOf(heading: HeadingNode, id: string): void {
  if (!heading.jsx) {
    const properties: OutlineProperties = heading.node.properties ?? {};
    properties.id = id;
    heading.node.properties = properties;
    return;
  }
  const attributes = Array.isArray(heading.node.attributes) ? heading.node.attributes : [];
  attributes.push({ type: 'mdxJsxAttribute', name: 'id', value: id });
  heading.node.attributes = attributes;
}

/** React keeps the last of two same-named JSX attributes. */
function lastAttribute(node: OutlineTree, name: string): OutlineAttribute | undefined {
  const attributes = node.attributes;
  if (!attributes) return undefined;
  for (let i = attributes.length - 1; i >= 0; i--) {
    if (attributes[i].name === name) return attributes[i];
  }
  return undefined;
}

/** A prop's value after the attribute gate, when it is a non-empty string. */
function textProp(node: OutlineTree, name: string): string | undefined {
  const attribute = lastAttribute(node, name);
  const value = attribute && componentPropValue({ ...attribute, name });
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The anchor written on an HTML tag or a declared component. No other component is known to render its id. */
function anchorOf(node: OutlineTree, declared: Readonly<Record<string, FragmentOutlineProps>>): string | undefined {
  if (node.type !== 'mdxJsxFlowElement' && node.type !== 'mdxJsxTextElement') return undefined;
  const { name } = node;
  if (typeof name !== 'string') return undefined;
  if (Object.prototype.hasOwnProperty.call(declared, name)) return textProp(node, declared[name].id);
  return isFragmentComponentName(name) ? undefined : textProp(node, 'id');
}

/** The contents entry of a declared component that has a contents text beside its anchor. */
function componentOf(
  node: OutlineTree,
  id: string,
  declared: Readonly<Record<string, FragmentOutlineProps>>,
): FragmentOutlineComponent | undefined {
  const component = node.name;
  if (typeof component !== 'string' || !Object.prototype.hasOwnProperty.call(declared, component)) return undefined;
  const text = textProp(node, declared[component].text);
  return text === undefined ? undefined : { component, id, text };
}

interface OutlineVisitor {
  heading(entry: FragmentHeading): void;
  component?(entry: FragmentOutlineComponent): void;
}

/** Reserve all explicit targets before slugging, then report entries in the order they appear in the render tree. */
export function applyHeadingIds(
  tree: OutlineTree,
  declared: Readonly<Record<string, FragmentOutlineProps>>,
  visitor: OutlineVisitor,
  source?: Root,
): FragmentOutlineEntry[] {
  const targets = source && new Map<string, OutlineTarget>();
  const headings: { heading: HeadingNode; id?: string }[] = [];
  const reserved = new Set<string>();
  walk(tree, (node) => {
    const heading = headingOf(node);
    if (heading) {
      const id = existingIdOf(heading);
      if (id !== undefined) reserved.add(id);
      headings.push({ heading, id });
    } else {
      const anchor = anchorOf(node, declared);
      if (anchor === undefined) return;
      reserved.add(anchor);
      const component = componentOf(node, anchor, declared);
      if (!component) return;
      visitor.component?.(component);
      const range = targets && sourceRange(node.position);
      if (targets && range) targets.set(range, { kind: 'component', ...component });
    }
  });

  const slugger = new GithubSlugger();
  for (const { heading, id: existing } of headings) {
    const text = textOf(heading.node);
    const id = existing ?? idFor(text, slugger, reserved);
    if (existing === undefined) setIdOf(heading, id);
    visitor.heading({ depth: heading.depth, id, text });
    const range = targets && sourceRange(heading.node.position);
    if (targets && range) {
      // Preserve the legacy reader's first-id rule without linking to a shadowed JSX attribute.
      const anchor = heading.jsx && existing !== undefined ? lastAttribute(heading.node, 'id')?.value : id;
      if (typeof anchor === 'string' && anchor !== '') {
        targets.set(range, { kind: 'heading', depth: heading.depth, id: anchor, text });
      }
    }
  }
  return source && targets?.size ? sourceOrder(source, targets) : [];
}
