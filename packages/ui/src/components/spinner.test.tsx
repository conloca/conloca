import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Spinner } from '../index.js';

describe('Spinner', () => {
  it('announces Loading… unless decorative', () => {
    const announced = renderToStaticMarkup(<Spinner />);
    expect(announced).toContain('role="status"');
    expect(announced).toContain('Loading…');
    const decorative = renderToStaticMarkup(<Spinner decorative />);
    expect(decorative).not.toContain('role="status"');
    expect(decorative).not.toContain('Loading…');
  });

  it('is muted on its own and takes the colour of the control it sits in when decorative', () => {
    expect(renderToStaticMarkup(<Spinner />)).toContain('text-muted');
    expect(renderToStaticMarkup(<Spinner decorative />)).not.toContain('text-muted');
  });

  it('stops under reduced motion', () => {
    const markup = renderToStaticMarkup(<Spinner />);
    expect(markup).toContain('animate-spin');
    expect(markup).toContain('motion-reduce:animate-none');
  });

  it('delays its icon 300 ms by default', () => {
    // The default comes from the token; only an explicit delay sets it inline.
    expect(renderToStaticMarkup(<Spinner />)).not.toContain('style=');
    expect(renderToStaticMarkup(<Spinner decorative delay={500} />)).toContain(
      'style="--conloca-ds-spinner-delay:500ms"',
    );
    expect(renderToStaticMarkup(<Spinner />)).toContain('delay-(--conloca-ds-spinner-delay)');
  });

  it('keeps the icon box while hidden', () => {
    const markup = renderToStaticMarkup(<Spinner decorative size="sm" />);
    expect(markup).toContain('data-slot="spinner"');
    expect(markup).toContain('h-3 w-3');
    expect(markup).toMatch(/<svg[^>]*data-slot="spinner"[^>]*starting:opacity-0[^>]*h-3 w-3/);
  });
});
