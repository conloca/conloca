import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Disclosure } from '../index.js';

describe('Disclosure', () => {
  it('its summary is at least 24 px tall', () => {
    expect(renderToStaticMarkup(<Disclosure summary="Add details">Body</Disclosure>)).toMatch(
      /<summary class="[^"]*\bmin-h-6\b/,
    );
  });
});
