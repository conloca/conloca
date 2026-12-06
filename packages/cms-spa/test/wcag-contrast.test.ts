import { expect, test } from 'bun:test';
import { contrast } from '../src/components/editor/wcag-contrast.js';

test('a translucent or transparent colour throws, so callers composite it first', () => {
  expect(() => contrast('rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)')).toThrow('not an opaque');
  expect(() => contrast('rgba(12, 10, 9, 0.4)', 'rgb(255, 255, 255)')).toThrow('not an opaque');
  expect(() => contrast('color(srgb 0.1 0.2 0.3 / 0)', 'rgb(255, 255, 255)')).toThrow('not an opaque');
  expect(contrast('color(srgb 0 0 0)', 'rgb(255, 255, 255)')).toBeCloseTo(21);
});
