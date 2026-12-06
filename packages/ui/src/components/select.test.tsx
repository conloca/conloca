import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Select } from '../index.js';

describe('Select', () => {
  it('md is 2.125rem (34px at the default text size) and sm 1.75rem (28px)', () => {
    expect(renderToStaticMarkup(<Select />)).toContain('h-[2.125rem]');
    expect(renderToStaticMarkup(<Select size="sm" />)).toContain('h-[1.75rem]');
  });

  it('aria-invalid draws the danger outline', () => {
    expect(renderToStaticMarkup(<Select aria-invalid />)).toContain('aria-invalid:not-focus-visible:outline-danger');
  });
});
