import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Avatar, Badge, CornerCount, Count, StatusDot } from '../index.js';

describe('Badge', () => {
  it('each tone uses its status role', () => {
    const tones = [
      ['neutral', 'bg-subtle text-muted'],
      ['accent', 'bg-tint text-foreground'],
      ['warning', 'bg-warning-subtle text-warning'],
      ['danger', 'bg-danger-subtle text-danger'],
      ['success', 'bg-success-subtle text-success'],
    ] as const;
    for (const [tone, classes] of tones) {
      expect(renderToStaticMarkup(<Badge tone={tone}>x</Badge>)).toContain(classes);
    }
    expect(renderToStaticMarkup(<Badge>x</Badge>)).toContain(tones[0][1]);
  });

  it('Count uses tabular numbers', () => {
    const markup = renderToStaticMarkup(<Count value={12} label="12 open" />);
    expect(markup).toContain('tabular-nums');
    expect(markup).toContain('<span aria-hidden="true">12</span><span class="sr-only">12 open</span>');
    expect(markup).toContain('bg-primary text-on-primary');
    expect(renderToStaticMarkup(<Count value={3} inverted />)).toContain('bg-panel text-foreground');
  });

  it('CornerCount keeps its room with no count and caps the drawn number at 9+', () => {
    const none = renderToStaticMarkup(
      <CornerCount value={0}>
        <button type="button">x</button>
      </CornerCount>,
    );
    expect(none).toContain('me-4');
    expect(none).not.toContain('data-slot="count"');
    const many = renderToStaticMarkup(
      <CornerCount value={12} label="12 waiting">
        <button type="button">x</button>
      </CornerCount>,
    );
    expect(many).toContain('<span aria-hidden="true">9+</span><span class="sr-only">12 waiting</span>');
    expect(many).toContain('min-h-4 min-w-4');
  });
});

describe('StatusDot', () => {
  it('is hidden from assistive tech and draws its tone', () => {
    const markup = renderToStaticMarkup(<StatusDot tone="danger" />);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('text-danger');
  });
});

describe('Avatar', () => {
  it('names the person on the wrapper and shows initials or a silent image', () => {
    const initials = renderToStaticMarkup(<Avatar name="Maria Lopez" />);
    expect(initials).toContain('aria-label="Maria Lopez"');
    expect(initials).toContain('>ML<');
    const image = renderToStaticMarkup(<Avatar name="Ben" src="/b.png" size={24} />);
    expect(image).toContain('alt=""');
    expect(image).toContain('size-6');
    expect(renderToStaticMarkup(<Avatar name=" " />)).toContain('>?<');
  });
});
