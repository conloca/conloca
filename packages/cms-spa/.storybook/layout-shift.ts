import { expect } from 'storybook/test';
import { smallViewports } from './reachable.js';

/**
 * The widths a loading state is held against its loaded state: a 390px phone, an 800px tablet, a 1024px laptop and a
 * 1280px desktop.
 */
const layoutViewports = {
  viewport: {
    options: {
      phone390: smallViewports.viewport.options.phone390,
      tablet800: { name: 'Tablet 800', styles: { width: '800px', height: '1024px' } },
      laptop1024: { name: 'Laptop 1024', styles: { width: '1024px', height: '768px' } },
      desktop1280: { name: 'Desktop 1280', styles: { width: '1280px', height: '900px' } },
    },
  },
};
export const layoutViewport = (value: keyof typeof layoutViewports.viewport.options) => ({
  parameters: layoutViewports,
  globals: { viewport: { value, isRotated: false } },
});

type Edge = 'x' | 'y' | 'width' | 'height' | 'right';
/** Named rectangles, each with only the edges a comparison should hold still. */
export type Geometry = Record<string, Partial<Record<Edge, number>>>;

const ALL_EDGES: readonly Edge[] = ['x', 'y', 'width', 'height', 'right'];

/** `element`'s rectangle, limited to `edges` (an unknown item count changes a container's height, for one). */
export function box(element: Element, edges: readonly Edge[] = ALL_EDGES): Partial<Record<Edge, number>> {
  const rect = element.getBoundingClientRect();
  return Object.fromEntries(edges.map((edge) => [edge, rect[edge]]));
}

/** One measurement taken twice: a label, then the two readings (a missing reading is never close). */
export type Reading = readonly [label: string, now: number | undefined, then: number | undefined];

/** The readings more than `limit`px apart, as `label: now vs then` lines; assert the list empty to check them all at once. */
export function apart(limit: number, readings: readonly Reading[]): string[] {
  return readings
    .filter(([, now, then]) => !(Math.abs((now ?? Number.NaN) - (then ?? Number.NaN)) <= limit))
    .map(([label, now, then]) => `${label}: ${now} vs ${then}`);
}

/** The same rectangles, each edge within 2px of where it was. */
export async function expectSameGeometry(actual: Geometry, expected: Geometry) {
  await expect(Object.keys(actual)).toEqual(Object.keys(expected));
  const readings = Object.entries(expected).flatMap(([name, edges]) =>
    ALL_EDGES.filter((edge) => edges[edge] !== undefined).map(
      (edge): Reading => [`${name}.${edge}`, actual[name]?.[edge], edges[edge]],
    ),
  );
  await expect(apart(2, readings), 'edges that moved more than 2px').toEqual([]);
}
