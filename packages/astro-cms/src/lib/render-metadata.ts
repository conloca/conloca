import type { Config, PuckComponent } from '@puckeditor/core';
import { createElement } from 'react';
import type { DataContext } from '../types.js';

/**
 * The config to hand Puck's published render, with every block's and the root's render given the page's data
 * context as it was built.
 *
 * Puck's server render walks a top-level block's props, and the root's, through its field transforms after it has
 * put `puck` (and with it `metadata`) among them, and that walk copies every object it meets key by key: a Date in the
 * context — `page.timestamps` — reaches the render as `{}`. A block inside a slot gets `metadata` after the walk and
 * keeps its Dates, so only a page whose blocks sit straight on it, or a root render, loses them. Handing `metadata`
 * again at the render keeps the published render independent of that walk.
 */
export function withRenderMetadata(config: Config, metadata: DataContext): Config {
  // Rendered, never called: a site may ship a block's render as memo(...) or forwardRef(...).
  function hand<P extends object>(render: PuckComponent<P>): PuckComponent<P> {
    return (props) => createElement(render, { ...props, puck: { ...props.puck, metadata } });
  }

  return {
    ...config,
    ...(config.root?.render && { root: { ...config.root, render: hand(config.root.render) } }),
    components: Object.fromEntries(
      Object.entries(config.components).map(([name, component]) => [
        name,
        { ...component, render: hand(component.render) },
      ]),
    ),
  };
}
