import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Skeleton, SkeletonGroup } from '../index.js';

describe('Skeleton', () => {
  it('renders each shape hidden from assistive tech', () => {
    const heights = [
      ['line', 'h-4'],
      ['block', 'h-24'],
      ['row', 'min-h-12'],
      ['tile', 'aspect-square'],
    ] as const;
    for (const [shape, height] of heights) {
      const markup = renderToStaticMarkup(<Skeleton shape={shape} />);
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toContain('data-slot="skeleton"');
      expect(markup).toContain(height);
    }
  });

  it('groups announce one label', () => {
    const markup = renderToStaticMarkup(
      <SkeletonGroup label="Loading pages">
        <Skeleton />
        <Skeleton shape="row" />
      </SkeletonGroup>,
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-busy="true"');
    expect(markup.split('Loading pages')).toHaveLength(2);
    // The label's region is not itself busy, so assistive tech does not hold the label back.
    expect(markup).toMatch(/^<span role="status" class="sr-only">Loading pages<\/span><div aria-busy="true"/);
  });

  it('shapes pulse only under motion-safe', () => {
    const markup = renderToStaticMarkup(<Skeleton />);
    expect(markup).toContain('motion-safe:animate-skeleton');
    expect(markup).not.toMatch(/(?<!motion-safe:)animate-skeleton/);
  });
});
