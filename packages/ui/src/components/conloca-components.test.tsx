import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConlocaButton, ConlocaSegmentedControl } from '../index.js';

describe('website components', () => {
  it('the website button keeps its default look', () => {
    const markup = renderToStaticMarkup(<ConlocaButton>Go</ConlocaButton>);
    expect(markup).toContain('data-slot="conloca-button"');
    expect(markup).toContain('bg-[var(--color-bg-primary-initial)]');
    expect(markup).toContain('px-[8px]');
  });

  it('the website segmented control keeps its default classes', () => {
    const markup = renderToStaticMarkup(<ConlocaSegmentedControl />);
    const option = /<button[^>]*data-slot="conloca-segmented-control-option"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(option).toContain('h-[39px]');
    expect(option).toContain('text-[16px]');
    expect(markup).toContain('bg-[var(--color-bg-elevated-initial)]');
  });

  it('the editor segmented control is 28px on its track', () => {
    const markup = renderToStaticMarkup(<ConlocaSegmentedControl size="sm" aria-label="Show" />);
    const option = /<button[^>]*data-slot="conloca-segmented-control-option"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(option).toContain('h-7');
    expect(option).toContain('text-segment');
    expect(option).not.toContain('h-[39px]');
    expect(markup).toContain('bg-segment-track');
    expect(markup).not.toContain('bg-[var(--color-bg-elevated-initial)]');
  });
});
