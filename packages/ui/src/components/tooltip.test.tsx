import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button, Tooltip } from '../index.js';

describe('Tooltip', () => {
  it('shows its content hidden from assistive tech', () => {
    const markup = renderToStaticMarkup(
      <Tooltip content="No changes to save">
        <Button>Save</Button>
      </Tooltip>,
    );
    expect(markup).toMatch(/<span[^>]*aria-hidden="true"[^>]*data-slot="tooltip"[^>]*>No changes to save<\/span>/);
  });

  it('with empty content keeps the wrapper and draws no tooltip, so a trigger that only sometimes has one keeps its element', () => {
    const markup = renderToStaticMarkup(
      <Tooltip content="">
        <Button>Save</Button>
      </Tooltip>,
    );
    expect(markup).toMatch(/^<span class="inline-flex"><button/);
    expect(markup).not.toContain('data-slot="tooltip"');
  });

  // Chrome 111–113 and Safari 16.4–16.x have no popover API, so the `popover` attribute alone would not hide it.
  it('is hidden by its own class while closed, not only by the popover attribute', () => {
    const markup = renderToStaticMarkup(
      <Tooltip content="No changes to save">
        <Button>Save</Button>
      </Tooltip>,
    );
    expect(markup).toMatch(/<span[^>]*data-slot="tooltip"[^>]*class="[^"]*\bhidden\b[^"]*"/);
  });
});
