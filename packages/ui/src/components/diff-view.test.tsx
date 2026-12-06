import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssetTile, DiffView, DropZone, FloatingBar, Progress, StepList } from '../index.js';

describe('DiffView', () => {
  it('marks added and removed lines with a +/− gutter, not colour alone', () => {
    const markup = renderToStaticMarkup(
      <DiffView
        files={[{ path: 'a.json', change: 'modified' }]}
        selectedFile="a.json"
        onSelectFile={() => {}}
        lines={[
          { left: { kind: 'same', text: '{' }, right: { kind: 'same', text: '{' } },
          { left: { kind: 'removed', text: 'old' }, right: { kind: 'added', text: 'new' } },
        ]}
      />,
    );
    expect(markup).toMatch(/data-kind="removed"[^>]*bg-danger-subtle[^>]*><span[^>]*>−<\/span><pre[^>]*>old/);
    expect(markup).toMatch(/data-kind="added"[^>]*bg-success-subtle[^>]*><span[^>]*>\+<\/span><pre[^>]*>new/);
    expect(markup).toContain('aria-current="true"');
    expect(markup).toMatch(/a\.json<\/span><\/span><span[^>]*text-muted[^>]*>modified</);
  });

  it('names the two columns and numbers each side, skipping blank pads', () => {
    const markup = renderToStaticMarkup(
      <DiffView
        files={[{ path: 'a.json' }]}
        onSelectFile={() => {}}
        headers={{ left: 'Live (main)', right: 'Suggestion' }}
        lineNumbers
        lines={[
          { left: { kind: 'same', text: '{' }, right: { kind: 'same', text: '{' } },
          { left: { kind: 'blank', text: '' }, right: { kind: 'added', text: 'new' } },
          { left: { kind: 'same', text: '}' }, right: { kind: 'same', text: '}' } },
        ]}
      />,
    );
    expect(markup).toMatch(/>Live \(main\)<\/div><div[^>]*>Suggestion<\/div>/);
    const numbers = [...markup.matchAll(/data-slot="diff-line-number"[^>]*>(\d*)</g)].map((match) => match[1]);
    expect(numbers).toEqual(['1', '1', '', '2', '2', '3']);
  });
});

describe('StepList', () => {
  it('says each state in words, or the caller’s words', () => {
    const markup = renderToStaticMarkup(
      <StepList
        steps={[
          { key: 'a', state: 'done', title: 'Pushed' },
          { key: 'b', state: 'failed', title: 'Built' },
          { key: 'c', state: 'pending', title: 'Opened', status: 'Waiting on you' },
        ]}
      />,
    );
    expect(markup).toContain('Done');
    expect(markup).toContain('Failed');
    expect(markup).toContain('Waiting on you');
    expect(markup).toContain('text-success');
    expect(markup).toContain('text-danger');
  });
});

describe('Progress', () => {
  it('is a named progressbar with its values', () => {
    const markup = renderToStaticMarkup(<Progress label="Upload" value={1} max={4} />);
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuenow="1"');
    expect(markup).toContain('aria-valuemin="0"');
    expect(markup).toContain('aria-valuemax="4"');
    expect(markup).toContain('width:25%');
  });
});

describe('DropZone', () => {
  it('is a label around a hidden file input, dashed at rest', () => {
    const markup = renderToStaticMarkup(
      <DropZone onFiles={() => {}} accept="image/png">
        Drop
      </DropZone>,
    );
    expect(markup).toMatch(/^<label[^>]*outline-dashed/);
    expect(markup).toContain('type="file"');
    expect(markup).toContain('accept="image/png"');
  });
});

describe('FloatingBar', () => {
  it('is a named toolbar on the floating shadow', () => {
    const markup = renderToStaticMarkup(<FloatingBar aria-label="Selected assets">2 selected</FloatingBar>);
    expect(markup).toContain('role="toolbar"');
    expect(markup).toContain('aria-label="Selected assets"');
    expect(markup).toContain('shadow-floating');
  });
});

describe('AssetTile', () => {
  it('is one button with a checkbox only when selected, and static without handlers', () => {
    const selected = renderToStaticMarkup(
      <AssetTile name="hero.png" selected onSelect={() => {}} checkboxLabel="Select hero.png" />,
    );
    expect(selected.match(/<button /g)).toHaveLength(1);
    expect(selected).toContain('type="checkbox"');
    expect(selected).toContain('outline-focus');
    const resting = renderToStaticMarkup(<AssetTile name="hero.png" onSelect={() => {}} checkboxLabel="Select" />);
    expect(resting).not.toContain('type="checkbox"');
    const preview = renderToStaticMarkup(<AssetTile name="hero.png" src="/hero.png" />);
    expect(preview).not.toContain('<button');
    expect(preview).toContain('alt="hero.png"');
  });
});
