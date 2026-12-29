import cn from 'clsx';
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ElementAttributes, HostColumn, PageShell } from '../../host-style-probe.js';
import { joinSandboxPreviewStyles, PAGE_PREVIEW_L0_CSS } from '../../sandbox-preview-styles.js';
import { type SiteStyles, useSiteStyles } from '../../site-styles.js';

// flow-root keeps child margins inside the body, so its box is the content height and can shrink.
const EMPTY_DOCUMENT = '<!doctype html><html><head></head><body style="margin:0;display:flow-root"></body></html>';

/** The page a preview is drawn as. */
export interface PageLook {
  styles: SiteStyles;
  column: HostColumn | null;
  shell: PageShell;
}

/**
 * The page's own CSS, with none of our text look: where the site is silent, the page has the browser's defaults. After
 * it, what the frame needs: a height that follows the text, the paper measured behind the fragment (its section may be
 * the one that paints it) and the page's text column.
 */
function pageLookStyles({ styles, column, shell }: PageLook): string {
  const paper = shell.paper && `background: ${shell.paper} !important;`;
  const width = column && column.width + column.margins.start + column.margins.end;
  // Only inheritance comes from the probe. Rules on the blocks use the editor window's breakpoints in both panes.
  const wrapper = shell.around.length ? '#__sandbox_root' : '[data-conloca-page-root]';
  return `${styles.join('\n')}
html, body {
  width: auto !important; height: auto !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important;
  overflow: hidden !important; transition: none !important; ${paper}
}
body { display: flow-root !important; margin-right: auto !important; }
${shell.typography ? `${wrapper} { ${shell.typography} }` : ''}
${width ? `#__sandbox_root { box-sizing: content-box; width: auto; max-width: ${width}px; margin-inline: auto; }` : ''}`;
}

function setAttributes(element: Element, attributes: ElementAttributes): void {
  for (const name of element.getAttributeNames()) element.removeAttribute(name);
  for (const [name, value] of attributes) element.setAttribute(name, value);
}

// Duck-typed, not `instanceof Element`: the target usually belongs to another frame's realm.
const isElement = (target: EventTarget | null): target is Element =>
  target !== null && 'closest' in target && typeof target.closest === 'function';

/**
 * A preview never navigates: a followed link or image-map area would replace the frame (with target=_top or
 * _parent, the editor), and a form submit would too. A submit control's click is cancelled as well, since its
 * `form` attribute may name a form outside the preview whose submit event never passes through it. Cancelling the
 * click only stops the submit or reset; the control's own click handlers still run. Handles click, auxclick and
 * submit.
 */
export function preventLinkNavigation(event: Pick<Event, 'type' | 'target' | 'preventDefault'>): void {
  if (event.type === 'submit') {
    event.preventDefault();
    return;
  }
  const { target } = event;
  if (isElement(target) && target.closest('a, area, button, input[type=submit], input[type=image]')) {
    event.preventDefault();
  }
}

/**
 * The page's paper as the browser paints it behind the whole document: the background of `html`, else of `body`, else
 * the canvas of the page's colour scheme. A site with both schemes is pinned to its light one.
 */
function readPaper(body: HTMLElement, view: Window): CSSProperties {
  const html = body.ownerDocument.documentElement;
  const declared = view.getComputedStyle(html).colorScheme.split(/\s+/);
  const colorScheme = declared.includes('dark') && !declared.includes('light') ? 'dark' : 'light';
  html.style.colorScheme = colorScheme;
  const painted = [html, body]
    .map((element) => view.getComputedStyle(element).backgroundColor)
    .find((color) => color !== 'rgba(0, 0, 0, 0)');
  return { colorScheme, backgroundColor: painted ?? 'Canvas' };
}

/**
 * A same-origin frame the children render into, so the site's styles (and the
 * prose floor) apply to them without reaching the editor's own UI. Its height
 * follows its body.
 *
 * With `look` the frame uses the editor window's breakpoint width while its body fits the pane.
 */
export function InlinePreviewFrame({ children, title, look }: { children: ReactNode; title: string; look?: PageLook }) {
  const siteStyles = useSiteStyles();
  const styles = useMemo(
    () => (look ? pageLookStyles(look) : joinSandboxPreviewStyles(siteStyles, PAGE_PREVIEW_L0_CSS)),
    [look, siteStyles],
  );
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const [paneWidth, setPaneWidth] = useState<number>();
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [height, setHeight] = useState<number | '100vh'>();
  const [paper, setPaper] = useState<CSSProperties>();

  useEffect(() => {
    if (!frame) return undefined;
    const ready = () => {
      const doc = frame.contentDocument;
      // The initial about:blank document is replaced once the srcdoc loads; only the srcdoc one is kept.
      if (doc?.URL === 'about:srcdoc' && doc.readyState === 'complete' && doc.body) setBody(doc.body);
    };
    ready();
    frame.addEventListener('load', ready);
    return () => frame.removeEventListener('load', ready);
  }, [frame]);

  useEffect(() => {
    if (!body) return undefined;
    const doc = body.ownerDocument;
    for (const type of ['click', 'auxclick', 'submit']) doc.addEventListener(type, preventLinkNavigation, true);
    return () => {
      for (const type of ['click', 'auxclick', 'submit']) doc.removeEventListener(type, preventLinkNavigation, true);
    };
  }, [body]);

  useLayoutEffect(() => {
    if (!body) return undefined;
    const measured = Math.ceil(body.getBoundingClientRect().height);
    // If fitting the body changed its height, the content depends on the frame's viewport.
    // Use the editor's viewport instead and scroll the pane-width body, not the wider page.
    if (typeof height === 'number' && measured !== height) {
      setHeight('100vh');
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      const next = Math.ceil(body.getBoundingClientRect().height);
      if (height === undefined || next !== measured) setHeight(next);
    });
    observer.observe(body);
    return () => observer.disconnect();
  }, [body, height]);

  useEffect(() => {
    if (!pane) return undefined;
    const observer = new ResizeObserver(([entry]) => setPaneWidth(entry.contentRect.width));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [pane]);

  useEffect(() => {
    const view = body?.ownerDocument.defaultView;
    if (!body || !view || !styles) return;
    const html = body.ownerDocument.documentElement;
    if (look) {
      setAttributes(html, look.shell.html);
      setAttributes(body, look.shell.body);
    } else {
      html.style.colorScheme = '';
    }
    setPaper(readPaper(body, view));
  }, [body, styles, look]);

  return (
    // The padding is around the frame: inside it would narrow the site's column, and a site's `min-height: 100vh` plus
    // the padding would grow the frame without end. It continues the page's own paper.
    <div ref={look && setPane} className={cn('p-6', look && 'overflow-hidden')} style={paper}>
      <iframe
        ref={setFrame}
        title={title}
        srcDoc={EMPTY_DOCUMENT}
        className="block w-full max-w-none border-0"
        style={{ height: height ?? '100vh', width: look && '100vw' }}
      />
      {body && createPortal(<style data-conloca-preview-styles="">{styles}</style>, body.ownerDocument.head)}
      {body &&
        look &&
        paneWidth !== undefined &&
        createPortal(<style>{`body { max-width: ${paneWidth}px !important; }`}</style>, body.ownerDocument.head)}
      {body &&
        height === '100vh' &&
        createPortal(
          <style>{'body { max-height: 100vh !important; overflow: auto !important; }'}</style>,
          body.ownerDocument.head,
        )}
      {body && createPortal(children, body)}
    </div>
  );
}
