import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChoiceRow, Radio, RadioGroup } from '../index.js';

describe('RadioGroup', () => {
  it('checks the radio holding its value and keeps a description out of the label', () => {
    const html = renderToStaticMarkup(
      <RadioGroup aria-label="Role" defaultValue="admin">
        <Radio value="member" label="Member" />
        <Radio value="admin" label="Admin" description="Manages people" />
      </RadioGroup>,
    );
    expect(html).toContain('role="radiogroup"');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/<\/label><span id="[^"]+"[^>]*>Manages people/);
  });

  it('puts a ChoiceRow test id on its radio', () => {
    const html = renderToStaticMarkup(
      <RadioGroup aria-label="Format" defaultValue="puck">
        <ChoiceRow value="puck" title="Visual page" data-testid="page-format-puck" />
      </RadioGroup>,
    );
    expect(html).toMatch(
      /role="radio"[^>]*data-testid="page-format-puck"|data-testid="page-format-puck"[^>]*role="radio"/,
    );
  });
});

describe('ChoiceRow', () => {
  it('is named by its title and described by its meta', () => {
    const html = renderToStaticMarkup(
      <RadioGroup aria-label="Format" defaultValue="puck">
        <ChoiceRow value="puck" title="Visual page" meta="Blocks on a canvas" />
      </RadioGroup>,
    );
    // The id of the element the radio points at through `attr`, whichever side of `role` the attribute renders.
    const ref = (attr: string) => {
      const m = new RegExp(`role="radio"[^>]*${attr}="([^"]+)"|${attr}="([^"]+)"[^>]*role="radio"`).exec(html);
      return m?.[1] ?? m?.[2];
    };
    const text = (id: string | undefined) => new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(html)?.[1];
    expect(text(ref('aria-labelledby'))).toBe('Visual page');
    expect(text(ref('aria-describedby'))).toBe('Blocks on a canvas');
  });
});
