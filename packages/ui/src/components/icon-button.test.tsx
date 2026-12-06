import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { IconButton, X01Icon } from '../index.js';

describe('IconButton', () => {
  it('names the button by its label and never sets title', () => {
    const markup = renderToStaticMarkup(<IconButton icon={X01Icon} label="Close" />);
    expect(markup).toContain('aria-label="Close"');
    expect(markup).not.toContain('title=');
  });

  it('tooltip repeats the label hidden from assistive tech', () => {
    const markup = renderToStaticMarkup(<IconButton icon={X01Icon} label="Close" />);
    expect(markup).toMatch(/<span[^>]*aria-hidden="true"[^>]*data-slot="tooltip"[^>]*>Close<\/span>/);
  });
});

describe('IconButton tooltip alignment', () => {
  it('centres by default and passes `tooltipAlign` and `tooltipSide` through', () => {
    expect(renderToStaticMarkup(<IconButton icon={X01Icon} label="Close" />)).toContain('data-align="center"');
    const end = renderToStaticMarkup(
      <IconButton icon={X01Icon} label="Close" tooltipAlign="end" tooltipSide="bottom" />,
    );
    expect(end).toContain('data-align="end"');
    expect(end).toContain('data-side="bottom"');
    expect(renderToStaticMarkup(<IconButton icon={X01Icon} label="Close" tooltipAlign="start" />)).toContain(
      'data-align="start"',
    );
  });
});
