import {
  type FragmentVocabulary,
  fragmentComponentProps,
  fragmentHeadingIds,
  type JsonValue,
  parseFragmentMdx,
} from '@conloca/mdx/render';
import {
  type JsxEditorProps,
  markdown$,
  NestedLexicalEditor,
  useLexicalNodeRemove,
  useMdastNodeUpdater,
  useNestedEditorContext,
  useRealm,
} from '@mdxeditor/editor';
import type * as Mdast from 'mdast';
import { Component, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  isJsxDescriptor,
  readStringAttribute,
  useMdxComponents,
  withOutlineId,
  writeAttribute,
} from '../../mdx-components.js';
import { getSelectedBlock, setSelectedBlock } from '../../selected-block.js';
import { useSiteRender } from '../../site-render.js';
import { readAttrs } from '../../utils/mdast-tree.js';
import { preventLinkNavigation } from './InlinePreviewFrame.js';
import { offeredMdxComponents } from './offered-mdx-components.js';

interface BoundaryProps {
  name: string;
  /** Changing it retries a component that failed, eg after a prop edit. */
  resetKey: string;
  editable: ReactNode;
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

class ComponentBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidUpdate(previous: BoundaryProps) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <span className="conloca-generic-block__fallback" data-mdx-block={this.props.name} role="alert">
        <span className="conloca-generic-block__fallback-label">{`${this.props.name} failed to render: ${error.message}`}</span>
        {this.props.editable}
      </span>
    );
  }
}

/**
 * A fragment's component, rendered by the site's own component from its fragment vocabulary, with the same props
 * publish passes it. Its children are a nested editor, so the author types inside the real component.
 */
export function FragmentComponentBlock({ mdastNode }: JsxEditorProps) {
  const node = mdastNode;
  const name = node.name ?? '';
  const updater = useMdastNodeUpdater<typeof mdastNode>();
  const removeNode = useLexicalNodeRemove();
  const { lexicalNode } = useNestedEditorContext();
  const { vocabulary } = useSiteRender();
  const realm = useRealm();
  const known = useMdxComponents();
  const offered = offeredMdxComponents(known, vocabulary).find((d) => d.name === name);
  const descriptor = offered && isJsxDescriptor(offered) ? offered : undefined;
  const registered = known.some((d) => d.name === name);
  const SiteComponent = Object.keys(vocabulary.components).includes(name) ? vocabulary.components[name] : undefined;
  const block = mdastNode.type === 'mdxJsxFlowElement';
  const Wrapper = block ? 'div' : 'span';

  /**
   * `attributes` with the outline anchor made from the contents label if missing; the document is read only then. `own`
   * is an anchor in the document being made again, which the new one may take.
   */
  const withAnchor = useCallback(
    (attributes: typeof node.attributes, own?: string) => {
      const outline = vocabulary.outline?.[name];
      if (!outline) return attributes;
      return withOutlineId(
        attributes,
        outline,
        takenAnchors(() => realm.getValue(markdown$), vocabulary, own),
      );
    },
    [name, realm, vocabulary],
  );
  // The anchor a field's visit made as the window lost focus, the label maybe not whole yet, and that visit.
  const visitAnchor = useRef<{ visit: symbol; id: string } | null>(null);
  // The callbacks read the latest node and updater, so a prop edit after typing in the body, a second prop edit, or a
  // body written back twice before the block re-renders never builds on a stale snapshot.
  const bindings = useRef({ node, updater });
  bindings.current = { node, updater };
  // A component with no descriptor is inserted without a body: inventing children would crash a void component.
  // Sites declare a descriptor with `hasChildren` to get an editable body. A body that is there stays once its text is
  // deleted, or the caret would go with it.
  const hadChildren = useRef(false);
  hadChildren.current ||= node.children.length > 0;
  const hasChildren = descriptor?.hasChildren === true && (registered || hadChildren.current);
  // On the published page the body's blocks are the site component's own children, which the site spaces with rules
  // like `.section > * + *`; here they are the nested editor's children. The nested editor carries the component's
  // classes so those rules reach them (main.css keeps the component's box off it), as the root contenteditable
  // carries the page wrapper's classes. Read off the rendered element: only the site component knows its classes.
  // Written straight onto the element rather than through state, and only when a class is missing or stale: a
  // re-render of the block, or a class write the element already had, as its body mounts raced the author's first
  // caret placement in it.
  const bodyRef = useRef<HTMLElement | null>(null);
  const bodyClasses = useRef<string[]>([]);
  const syncBodyClass = useCallback(() => {
    const body = bodyRef.current;
    if (!body?.parentElement) return;
    const next = Array.from(body.parentElement.classList);
    const stale = bodyClasses.current.filter((token) => !next.includes(token));
    const missing = next.filter((token) => !body.classList.contains(token));
    if (stale.length > 0) body.classList.remove(...stale);
    if (missing.length > 0) body.classList.add(...missing);
    bodyClasses.current = next;
  }, []);
  const attachBody = useCallback(
    (element: HTMLElement | null) => {
      bodyRef.current = element;
      syncBodyClass();
    },
    [syncBodyClass],
  );
  // The component's classes may follow its props.
  useLayoutEffect(syncBodyClass);
  // The fallback card's classes are Conloca's chrome, not the site's.
  const bodyProps = useMemo(
    () => ({ ref: SiteComponent ? attachBody : undefined, 'data-conloca-block-body': block ? '' : undefined }),
    [SiteComponent, attachBody, block],
  );
  // The body has its own boundary: a body that fails to load shows the card without a body, where the component's
  // boundary would remount the same failing body in its card forever.
  const editable = hasChildren ? (
    <ComponentBoundary name={name} resetKey="" editable={null}>
      <NestedLexicalEditor<typeof mdastNode>
        getContent={(n) => n.children}
        // An edit to the body is an edit to the component: one read without an anchor gets it now. Leaving the body
        // writes it back unedited too, which is no edit.
        getUpdatedMdastNode={(_, children) => {
          const current = bindings.current.node;
          const edited = contentOf(children) !== contentOf(current.children);
          const next = withChildren(
            { ...current, attributes: edited ? withAnchor(current.attributes) : current.attributes },
            children,
          );
          bindings.current.node = next;
          return next;
        }}
        block={block}
        contentEditableProps={bodyProps}
      />
    </ComponentBoundary>
  ) : null;

  const blockKey = lexicalNode.getKey();
  const publish = useCallback(() => {
    if (!descriptor) return;
    setSelectedBlock({
      key: blockKey,
      name,
      descriptor,
      // readAttrs reads only the attributes, which flow and text elements share.
      attrs: readAttrs({ type: 'mdxJsxFlowElement', name, attributes: bindings.current.node.attributes, children: [] }),
      onPropChange: (propName: string, value: JsonValue | null | undefined) => {
        const current = bindings.current.node;
        const attributes = writeAttribute(current.attributes, propName, value);
        // Until the block re-renders, a second edit in the same tick builds on this one.
        bindings.current.node = { ...current, attributes };
        bindings.current.updater({ attributes });
      },
      // The anchor waits for the whole label: made as it is typed, it would keep the first letters for good.
      onFieldLeft: (propName: string, value: JsonValue | null | undefined, visit: symbol) => {
        const current = bindings.current.node;
        // A value written already (each key while co-editing, or as the window lost focus) leaves only the anchor.
        const written =
          value === readStringAttribute(current, propName)
            ? current.attributes
            : writeAttribute(current.attributes, propName, value);
        const idName = vocabulary.outline?.[name]?.id ?? '';
        const anchorOf = (attributes: typeof written) => readStringAttribute({ ...current, attributes }, idName);
        const id = anchorOf(current.attributes);
        // An anchor this visit made follows the label until the visit ends; one from before the visit never changes.
        const own = id && visitAnchor.current?.visit === visit && visitAnchor.current.id === id ? id : '';
        const remade = own && withAnchor(writeAttribute(written, idName, null), own);
        const attributes = remade && anchorOf(remade) !== own ? remade : withAnchor(written);
        if (attributes === current.attributes) return;
        if (anchorOf(attributes) !== id) visitAnchor.current = { visit, id: anchorOf(attributes) };
        bindings.current.node = { ...current, attributes };
        bindings.current.updater({ attributes });
      },
      onRemove: removeNode,
    });
  }, [descriptor, blockKey, name, removeNode, withAnchor, vocabulary]);
  // A component made in the editor gets its anchor as it mounts, once: run again on later edits, it would make one from
  // a label still being typed. One read from the file keeps its tag as written until it is edited, so opening and
  // saving changes nothing.
  const made = node.type === 'mdxJsxFlowElement' && !node.data?.sourceLayout;
  const anchoredOnMount = useRef(false);
  useEffect(() => {
    if (anchoredOnMount.current) return;
    anchoredOnMount.current = true;
    if (!made) return;
    const attributes = withAnchor(node.attributes);
    if (attributes !== node.attributes) bindings.current.updater({ attributes });
  }, [made, node, withAnchor]);
  const signature = JSON.stringify(node);
  // Keep the panel's attrs current while this block stays selected.
  // biome-ignore lint/correctness/useExhaustiveDependencies: republish when the node's content changes.
  useEffect(() => {
    if (getSelectedBlock()?.key === blockKey) publish();
  }, [signature, blockKey]);
  const select = publish;

  // React never passes `key` as a prop; publish's renderer drops it the same way.
  const { key: _key, ...props } = fragmentComponentProps(node.attributes);

  return (
    <Wrapper
      className="conloca-fragment-block"
      data-mdx-block={name}
      onFocusCapture={select}
      onClickCapture={(event) => {
        preventLinkNavigation(event);
        select();
      }}
      onAuxClickCapture={preventLinkNavigation}
      onSubmitCapture={preventLinkNavigation}
    >
      {SiteComponent ? (
        <ComponentBoundary name={name} resetKey={JSON.stringify(props)} editable={editable}>
          <SiteComponent {...props}>{editable}</SiteComponent>
        </ComponentBoundary>
      ) : (
        <span className="conloca-generic-block__fallback" data-mdx-block={name}>
          <span className="conloca-generic-block__fallback-label">{name}</span>
          {editable}
        </span>
      )}
    </Wrapper>
  );
}

/** What `nodes` say, without where they were read from or the layout they were read in, to tell an edit apart. */
function contentOf(nodes: readonly Mdast.Nodes[]): string {
  return JSON.stringify(nodes, (key, value) => (key === 'position' || key === 'data' ? undefined : value));
}

/** `node` with the nested editor's children; the editor writes the content kind the element holds. */
function withChildren<T extends object>(node: T, children: Mdast.RootContent[]): T {
  const next = { ...node };
  return Object.assign(next, { children });
}

/** The anchors `markdown` already uses, outlined components' and headings': a generated anchor must not take one. */
function anchorIdsIn(markdown: string, vocabulary: FragmentVocabulary): string[] {
  const outline = vocabulary.outline ?? {};
  let pending: Mdast.Nodes[];
  try {
    pending = [parseFragmentMdx(markdown)];
  } catch {
    return [];
  }
  const ids = fragmentHeadingIds(markdown, vocabulary);
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    const entry = node.type === 'mdxJsxFlowElement' && node.name ? outline[node.name] : undefined;
    const id = entry && node.type === 'mdxJsxFlowElement' ? readStringAttribute(node, entry.id) : '';
    if (id) ids.push(id);
    if ('children' in node) pending.push(...node.children);
  }
  return ids;
}

/**
 * `anchorIdsIn`, less one `own`, parsed only once iterated: `withOutlineId` reads it only when it makes an anchor, not
 * on each edit.
 */
function* takenAnchors(markdown: () => string, vocabulary: FragmentVocabulary, own?: string): Generator<string> {
  let skip = own;
  for (const id of anchorIdsIn(markdown(), vocabulary)) {
    if (id === skip) skip = undefined;
    else yield id;
  }
}
