import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Field, Input } from '../index.js';

const parse = (html: string) => {
  const attr = (tag: string, name: string) => new RegExp(`<${tag}[^>]*\\s${name}="([^"]*)"`).exec(html)?.[1];
  return { attr, ids: [...html.matchAll(/<(p|span)[^>]*\sid="([^"]*)"/g)].map((m) => m[2]) };
};

describe('Field', () => {
  it('wires label, help and error to the control', () => {
    const { attr, ids } = parse(
      renderToStaticMarkup(
        <Field label="Slug" help="Lowercase letters and dashes" error="Already taken">
          <Input />
        </Field>,
      ),
    );
    expect(attr('label', 'for')).toBe(attr('input', 'id'));
    expect(attr('input', 'aria-describedby')?.split(' ')).toEqual(ids);
    expect(ids).toHaveLength(2);
    expect(attr('input', 'aria-invalid')).toBe('true');
  });

  it('an error present on first render has no alert role', () => {
    const html = renderToStaticMarkup(
      <Field label="Slug" error="Already taken">
        <Input />
      </Field>,
    );
    expect(html).toContain('Already taken');
    expect(html).not.toContain('role="alert"');
  });
});
