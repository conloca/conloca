import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Checkbox } from '../index.js';

describe('Checkbox', () => {
  it('is a native checkbox inside the label that names it, in the primary colour', () => {
    const html = renderToStaticMarkup(<Checkbox label="Notify me" defaultChecked />);
    expect(html).toMatch(/^<label[^>]*><input[^>]*type="checkbox"[^>]*>Notify me<\/label>$/);
    expect(html).toContain('accent-primary');
  });
});
