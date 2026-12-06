import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Banner, Card, Separator } from '../index.js';

describe('Banner', () => {
  it('has no icon slot', () => {
    // @ts-expect-error `icon` is gone: banners draw no icon.
    const markup = renderToStaticMarkup(<Banner variant="info" icon={<svg />} />);
    expect(markup).not.toContain('<svg');
  });

  it('danger is an alert, others a status', () => {
    expect(renderToStaticMarkup(<Banner variant="danger">x</Banner>)).toContain('role="alert"');
    for (const variant of ['info', 'warning', 'success'] as const) {
      expect(renderToStaticMarkup(<Banner variant={variant}>x</Banner>)).toContain('role="status"');
    }
    expect(renderToStaticMarkup(<Banner variant="danger" role="status" />)).toContain('role="status"');
  });

  it('busy shows a decorative spinner', () => {
    const busy = renderToStaticMarkup(<Banner variant="info" busy />);
    expect(busy).toContain('data-slot="spinner"');
    expect(busy).not.toContain('Loading…');
    expect(renderToStaticMarkup(<Banner variant="info" />)).not.toContain('data-slot="spinner"');
  });

  it('draws a strip by default and an outlined box inline', () => {
    expect(renderToStaticMarkup(<Banner variant="warning" />)).toContain('warning-edge');
    const inline = renderToStaticMarkup(<Banner variant="warning" layout="inline" />);
    expect(inline).toContain('outline-warning');
    expect(inline).not.toContain('shadow-');
  });
});

describe('Card', () => {
  it('floats only when asked', () => {
    expect(renderToStaticMarkup(<Card />)).not.toContain('shadow-floating');
    expect(renderToStaticMarkup(<Card floating />)).toContain('shadow-floating');
    expect(renderToStaticMarkup(<Card />)).toContain('rounded-[12px]');
  });
});

describe('Separator', () => {
  it('draws a line in either orientation', () => {
    expect(renderToStaticMarkup(<Separator />)).toContain('aria-orientation="vertical"');
    expect(renderToStaticMarkup(<Separator orientation="horizontal" />)).toContain('bg-line');
  });
});
