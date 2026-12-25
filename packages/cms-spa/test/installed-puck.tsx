/// <reference lib="dom" />
import { afterAll, beforeAll, mock } from 'bun:test';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import * as preloaded from '@puckeditor/core';
import { type ComponentProps, useMemo } from 'react';
import { puckHook, readMockPuck } from './puck-hook.js';

const puckMock = { ...preloaded };
// The preload answers for the package's name; its CommonJS build is the same Puck under another path.
const fromHere = createRequire(import.meta.url);
const installed: typeof preloaded = fromHere(
  join(dirname(fromHere.resolve('@puckeditor/core/package.json')), 'dist/index.js'),
);
const usePuck = installed.createUsePuck();

/**
 * Stands for the canvas and the first block's field: its `text` in an input, what the second block `shows`, and a
 * button per block that selects it as a click on the canvas does. Under it is Puck's own side panel, for the
 * selected block.
 */
function Surface() {
  const content = usePuck((state) => state.appState.data.content);
  const [text, feed] = content;
  const dispatch = usePuck((state) => state.dispatch);
  const back = usePuck((state) => state.history.back);
  const hasPast = usePuck((state) => state.history.hasPast);
  if (!text) return null;
  return (
    <>
      <input
        aria-label="Text"
        value={text.props.text}
        onChange={(event) =>
          dispatch({
            type: 'replace',
            destinationIndex: 0,
            destinationZone: 'root:default-zone',
            data: { ...text, props: { ...text.props, text: event.currentTarget.value } },
          })
        }
      />
      <output aria-label="Feed">{feed?.props.shows}</output>
      <button type="button" disabled={!hasPast} onClick={back}>
        Undo
      </button>
      {content.map(({ type, props }, index) => (
        <button
          key={props.id}
          type="button"
          onClick={() =>
            dispatch({
              type: 'setUi',
              ui: { itemSelector: { index, zone: 'root:default-zone' } },
              recordHistory: false,
            })
          }
        >
          Select {type}
        </button>
      ))}
      <installed.Puck.Fields />
    </>
  );
}

/** The installed Puck with the editor's own parts inside it, without its canvas frame. */
function PuckWithoutCanvas({ config, data, metadata, onChange, overrides }: ComponentProps<typeof installed.Puck>) {
  const { puck, fields, fieldTypes } = overrides ?? {};
  // Kept while the editor's own is: new overrides re-render Puck, and that hides what a resolve that is over at once does.
  const inside = useMemo(() => ({ puck, fields, fieldTypes }), [puck, fields, fieldTypes]);
  return (
    <installed.Puck
      config={config}
      data={data}
      metadata={metadata}
      onChange={onChange}
      overrides={inside}
      iframe={{ enabled: false }}
    >
      <Surface />
    </installed.Puck>
  );
}

/** Mounts the installed Puck for the tests of the file that calls it, in place of the mock the suite's preload set. */
export function mountInstalledPuck(): void {
  beforeAll(async () => {
    puckHook.read = usePuck;
    await mock.module('@puckeditor/core', () => ({ ...installed, Puck: PuckWithoutCanvas }));
  });
  // Bun keeps a module mock for the files that run after this one.
  afterAll(async () => {
    puckHook.read = readMockPuck;
    await mock.module('@puckeditor/core', () => puckMock);
  });
}
