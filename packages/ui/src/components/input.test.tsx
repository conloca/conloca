import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Input } from '../index.js';

describe('Input', () => {
  it('md is 2.125rem (34px at the default text size) and sm 1.75rem (28px)', () => {
    expect(renderToStaticMarkup(<Input />)).toContain('h-[2.125rem]');
    expect(renderToStaticMarkup(<Input size="sm" />)).toContain('h-[1.75rem]');
  });

  it('aria-invalid draws the danger outline', () => {
    expect(renderToStaticMarkup(<Input aria-invalid />)).toContain('aria-invalid:not-focus-visible:outline-danger');
  });
});
