import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Alert01Icon } from './index.js';

describe('icons', () => {
  it('an unnamed icon is hidden from assistive technology', () => {
    const markup = renderToStaticMarkup(<Alert01Icon />);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain('role=');
  });

  it('an icon given aria-label or aria-labelledby is an image, not hidden', () => {
    for (const props of [{ 'aria-label': 'Copy failed' }, { 'aria-labelledby': 'x' }]) {
      const markup = renderToStaticMarkup(<Alert01Icon {...props} />);
      expect(markup).toContain('role="img"');
      expect(markup).not.toContain('aria-hidden');
    }
  });
});
