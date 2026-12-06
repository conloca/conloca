import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Textarea } from '../index.js';

describe('Textarea', () => {
  it('is at least 5rem (80px at the default text size) tall and resizes vertically', () => {
    const markup = renderToStaticMarkup(<Textarea />);
    expect(markup).toContain('min-h-20');
    expect(markup).toContain('resize-y');
  });

  it('aria-invalid draws the danger outline', () => {
    expect(renderToStaticMarkup(<Textarea aria-invalid />)).toContain('aria-invalid:not-focus-visible:outline-danger');
  });
});
