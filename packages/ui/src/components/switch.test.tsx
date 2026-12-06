import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Switch } from '../index.js';

describe('Switch', () => {
  it('has the switch role, its state and the label before it', () => {
    const html = renderToStaticMarkup(<Switch label="Draft" defaultChecked />);
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="true"');
    expect(html.indexOf('Draft')).toBeLessThan(html.indexOf('role="switch"'));
  });
});
