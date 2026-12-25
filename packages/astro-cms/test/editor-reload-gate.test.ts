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
    expect(gate.isForOwnSave(RELOAD)).toBe(true);
    gate.noteChange('.astro/data-store.json');
    gate.noteChange('b.vxjson');
    gate.wait(RELOAD_WINDOW_MS);
    expect(gate.isForOwnSave(RELOAD)).toBe(true);
    expect(gate.isForOwnSave(RELOAD)).toBe(true);
  });

  it('reloads for a page another program wrote, also right after a save in the editor', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.isForOwnSave(RELOAD)).toBe(true);
    gate.foreign.add('a.vxjson');
    expect(gate.isForOwnSave(RELOAD)).toBe(false);
  });

  it.each(['sites.json', 'src/pages/index.astro'])('reloads for %s changed beside a save', (file) => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    gate.noteChange(file);
    expect(gate.isForOwnSave(RELOAD)).toBe(false);
    // That reload is done; the next save is again only a save.
    gate.noteChange('a.vxjson');
    expect(gate.isForOwnSave(RELOAD)).toBe(true);
  });

  it('reloads when no change explains it, or the last save is long ago', () => {
    const gate = openGate();
    expect(gate.isForOwnSave(RELOAD)).toBe(false);
    gate.noteChange('a.vxjson');
    gate.wait(RELOAD_WINDOW_MS + 1);
    expect(gate.isForOwnSave(RELOAD)).toBe(false);
  });

  it('reloads when Vite has bundled the dependencies again', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    gate.bundleAgain();
    expect(gate.isForOwnSave(RELOAD)).toBe(false);
  });

  it('leaves the other messages to the browser alone', () => {
    const gate = openGate();
    gate.noteChange('a.vxjson');
    expect(gate.isForOwnSave({ type: 'custom', event: 'conloca:content-update', data: {} })).toBe(false);
  });
});
