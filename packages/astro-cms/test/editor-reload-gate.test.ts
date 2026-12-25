import { describe, expect, it } from 'bun:test';
import { createEditorReloadGate, RELOAD_WINDOW_MS } from '../src/plugin-spa.js';

const RELOAD = { type: 'full-reload', path: '*' } as const;

/** A gate over files named for what they are; `foreign` holds the content files another program wrote last. */
function openGate() {
  let time = 0;
  let deps = 'bundled';
  const foreign = new Set<string>();
  const gate = createEditorReloadGate(
    {
      isContent: (file) => file.endsWith('.vxjson'),
      isOwnWrite: (file) => !foreign.has(file),
      isByproduct: (file) => file.startsWith('.astro/'),
      bundledDeps: () => deps,
    },
    () => time,
  );
  return {
    ...gate,
    foreign,
    wait: (ms: number) => {
      time += ms;
    },
    bundleAgain: () => {
      deps = 'bundled again';
    },
  };
}

describe('createEditorReloadGate', () => {
  it('knows every reload Astro sends for saves made in the editor, also for several quick ones', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
    gate.noteChange('.astro/data-store.json');
    gate.noteChange('b.vxjson');
    gate.wait(RELOAD_WINDOW_MS);
    expect(gate.contentReload(RELOAD)).toBe('own-save');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
  });

  it('tells every reload for a page another program wrote from those for saves, before and after it', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
    gate.foreign.add('b.vxjson');
    gate.noteChange('b.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('elsewhere');
    // Astro sends the second once its data store is written.
    gate.noteChange('.astro/data-store.json');
    gate.wait(RELOAD_WINDOW_MS);
    expect(gate.contentReload(RELOAD)).toBe('elsewhere');
    gate.noteChange('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
  });

  it('knows another program wrote a page right after a save in the editor', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
    gate.foreign.add('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('elsewhere');
  });

  it.each([
    ['sites.json', 'a save'],
    ['src/pages/index.astro', 'a save'],
    ['sites.json', 'a page another program wrote'],
    ['src/pages/index.astro', 'a page another program wrote'],
  ])('reloads for %s changed beside %s', (file, beside) => {
    const gate = openGate();
    if (beside !== 'a save') gate.foreign.add('b.vxjson');
    gate.noteChange('b.vxjson');
    gate.noteChange(file);
    expect(gate.contentReload(RELOAD)).toBeUndefined();
    expect(gate.contentReload(RELOAD)).toBeUndefined();
    // That reload is done; the next save is again only a save.
    gate.noteChange('a.vxjson');
    expect(gate.contentReload(RELOAD)).toBe('own-save');
  });

  it('reloads when no change explains it, or the last save is long ago', () => {
    const gate = openGate();
    expect(gate.contentReload(RELOAD)).toBeUndefined();
    gate.noteChange('a.vxjson');
    gate.wait(RELOAD_WINDOW_MS + 1);
    expect(gate.contentReload(RELOAD)).toBeUndefined();
  });

  it('reloads when Vite has bundled the dependencies again', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    gate.bundleAgain();
    expect(gate.contentReload(RELOAD)).toBeUndefined();
  });

  it('leaves the other messages to the browser alone', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.contentReload({ type: 'custom', event: 'conloca:content-update', data: {} })).toBeUndefined();
  });
});
