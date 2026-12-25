import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createServer, type HotPayload, type ViteDevServer } from 'vite';
import { siteRenderPlugin, VIRTUAL_SITE_RENDER } from '../src/lib/site-render-plugin.js';

const COMPONENTS = "import { Callout } from './Callout';\nexport const fragmentComponents = { Callout };\n";
const CALLOUT = 'export const Callout = () => null;\n';

describe("the dev editor's module of the site's fragment components", () => {
  let root: string;
  let server: ViteDevServer;
  let sent: HotPayload[];
  /** Called once the server has dealt with a change. */
  let dealtWith: (() => void) | undefined;

  const write = async (name: string, text: string) => {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), text);
  };
  /** The libraries Vite met after its first bundling: with one, it loads every open page again. */
  const bundledAnew = () => Object.keys(server.environments.client.depsOptimizer?.metadata.discovered ?? {});
  /** What an editor that opens now gets. */
  const opened = async () => (await server.environments.client.transformRequest(`\0${VIRTUAL_SITE_RENDER}`))?.code;
  /** Writes `name`, or deletes it without a `text`, and answers the modules the open editors are told to load again. */
  const change = async (name: string, text?: string) => {
    sent.length = 0;
    await (text === undefined ? rm(join(root, name)) : write(name, text));
    const { promise, resolve } = Promise.withResolvers<void>();
    dealtWith = resolve;
    server.watcher.emit(text === undefined ? 'unlink' : 'change', join(root, name));
    await promise;
    return sent.flatMap((payload) => (payload.type === 'update' ? payload.updates.map(({ path }) => path) : []));
  };
  /** Makes those changes one after the other, as in an editor, and answers which ones load every page again. */
  const reloadsOf = async (changes: [name: string, text?: string][]) => {
    const reloads: string[] = [];
    for (const [name, text] of changes) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- one change after the other.
      await change(name, text);
      if (sent.some(({ type }) => type === 'full-reload'))
        reloads.push(`${text === undefined ? 'delete' : 'edit'} ${name}`);
    }
    return reloads;
  };
  /** Loads a stylesheet as the open editor does: only then Vite knows whether it takes in its own changes. */
  const loadStyles = (name: string) => server.environments.client.transformRequest(`/${name}`);

  // Vite relies on timers the simulated browser of the test setup replaces.
  beforeAll(() => GlobalRegistrator.unregister());
  afterAll(() => GlobalRegistrator.register());

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'conloca-site-render-')));
    await write('src/components.ts', COMPONENTS);
    await write('src/Callout.ts', CALLOUT);
    await write('node_modules/late/package.json', '{"name":"late","type":"module","exports":{"import":"./index.js"}}');
    await write('node_modules/late/index.js', 'export const late = 1;');
    sent = [];
    server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      server: {
        middlewareMode: true,
        ws: false,
        // The test reports each change itself.
        watch: { ignored: ['**'] },
        hotUpdateEnvironments: async ({ environments }, update) => {
          await Promise.all(Object.values(environments).map(update));
          dealtWith?.();
        },
      },
      plugins: [
        siteRenderPlugin(join(root, 'src/components.ts'), {}),
        {
          name: 'watching',
          enforce: 'pre',
          transform(code, id) {
            // Tailwind registers the files a stylesheet's classes come from, and the patterns it finds them with.
            if (id.endsWith('.css')) this.addWatchFile(join(root, '**/*'));
            for (const [, file = ''] of code.matchAll(/@(?:reference|source) '(.+?)'/g)) {
              this.addWatchFile(join(dirname(id), file));
            }
            if (id.endsWith('tokens.ts')) this.addWatchFile(join(root, 'src/tokens.yaml'));
          },
        },
        {
          name: 'editor',
          resolveId: (id) => (id === '/editor.js' ? id : null),
          load: (id) =>
            id === '/editor.js'
              ? `import('${VIRTUAL_SITE_RENDER}'); import.meta.hot.accept('${VIRTUAL_SITE_RENDER}', () => {});`
              : null,
        },
      ],
    });
    server.environments.client.hot.send = (payload: HotPayload | string) => {
      if (typeof payload !== 'string') sent.push(payload);
    };
    await server.environments.client.transformRequest('/editor.js');
  });

  afterEach(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });

  it('says which file does not compile, and where, instead of failing in the browser', async () => {
    await write('src/Callout.ts', 'export const Callout = ;\n');

    const code = await opened();

    expect(code).toContain('throw new Error(');
    expect(code).toContain('src/Callout.ts');
  });

  it('leaves an open editor alone while a file does not compile, and brings the file once it does', async () => {
    expect(await opened()).toContain('/src/components.ts');

    expect(await change('src/Callout.ts', 'export const Callout = ;\n')).toEqual([]);
    expect(sent).toEqual([]);
    expect(await change('src/Callout.ts', CALLOUT)).toEqual(['/editor.js']);
  });

  it('brings a component from a new file to an open editor', async () => {
    await opened();
    await write('src/Badge.ts', 'export const Badge = () => null;\n');

    expect(await change('src/components.ts', `export { Badge } from './Badge';\n${COMPONENTS}`)).toEqual([
      '/editor.js',
    ]);
  });

  it('keeps a library the editor does not have from an open editor, which Vite would load again for it', async () => {
    await opened();
    await write('src/Badge.ts', "import { late } from 'late';\nexport const Badge = () => late;\n");

    expect(await change('src/components.ts', `export { Badge } from './Badge';\n${COMPONENTS}`)).toEqual([]);
    expect(bundledAnew()).not.toContain('late');
    // The next editor to open has it, and changes reach the open ones again.
    expect(await opened()).toContain('/src/components.ts');
    expect(await change('src/Callout.ts', `${CALLOUT}// Changed.\n`)).toEqual(['/editor.js']);
  });

  it('keeps that library waiting while other files are saved', async () => {
    await opened();
    expect(await change('src/Callout.ts', `import 'late';\n${CALLOUT}`)).toEqual([]);
    await write('src/Badge.ts', 'export const Badge = () => null;\n');

    expect(await change('src/components.ts', `export { Badge } from './Badge';\n${COMPONENTS}`)).toEqual([]);
    expect(sent).toEqual([]);
    expect(bundledAnew()).not.toContain('late');
    // Without it, both changes reach the open editor.
    expect(await change('src/Callout.ts', CALLOUT)).toEqual(['/editor.js']);
  });

  it('finds that library behind a path that names another file in another folder', async () => {
    await write('src/Callout.ts', `import './parts';\n${CALLOUT}`);
    await write('src/parts.ts', 'export {};\n');
    await opened();
    await write('src/card/Card.ts', "import './parts';\nexport const Card = () => null;\n");
    await write('src/card/parts.ts', "import 'late';\n");

    expect(await change('src/components.ts', `export { Card } from './card/Card';\n${COMPONENTS}`)).toEqual([]);
    expect(bundledAnew()).not.toContain('late');
  });

  it('brings a change that imports only types from a library the editor does not have', async () => {
    await opened();

    expect(await change('src/Callout.ts', `import type { Late } from 'late';\n${CALLOUT}`)).toEqual(['/editor.js']);
  });

  it('does not load an open editor again for a file its components no longer use', async () => {
    await write('src/Callout.ts', `import './format';\n${CALLOUT}`);
    await write('src/format.ts', "import './digits';\n");
    await write('src/digits.ts', 'export {};\n');
    await opened();
    expect(await change('src/Callout.ts', CALLOUT)).toEqual(['/editor.js']);

    expect(
      await reloadsOf([['src/digits.ts', 'export const digits = 2;\n'], ['src/format.ts'], ['src/digits.ts']]),
    ).toEqual([]);
  });

  it('does not load an open editor again for a stylesheet or data file its components no longer use', async () => {
    await write('src/Callout.ts', `import './callout.module.css';\nimport './tokens';\n${CALLOUT}`);
    await write('src/callout.module.css', '.callout { color: red; }\n');
    await write('src/tokens.ts', 'export {};\n');
    await write('src/tokens.yaml', 'color: red\n');
    await opened();
    await loadStyles('src/callout.module.css');
    expect(await change('src/Callout.ts', CALLOUT)).toEqual(['/editor.js']);

    expect(
      await reloadsOf([
        ['src/callout.module.css', '.callout { color: blue; }\n'],
        ['src/callout.module.css'],
        ['src/tokens.yaml', 'color: blue\n'],
        ['src/tokens.yaml'],
      ]),
    ).toEqual([]);
  });

  it('does not load an open editor again for a stylesheet that another one no longer uses', async () => {
    await write('src/Callout.ts', `import './callout.module.css';\n${CALLOUT}`);
    await write('src/callout.module.css', "@import './base.css';\n.callout { color: red; }\n");
    await write('src/base.css', '.base { color: blue; }\n');
    await opened();
    await loadStyles('src/callout.module.css');
    expect(await change('src/callout.module.css', '.callout { color: red; }\n')).toEqual(['/editor.js']);
    await loadStyles('src/callout.module.css');

    expect(await reloadsOf([['src/base.css', '.base { color: red; }\n'], ['src/base.css']])).toEqual([]);
  });

  it('does not load an open editor again when the folder of an unused component is deleted', async () => {
    await write('src/components.ts', "import './card/Card';\nexport const fragmentComponents = {};\n");
    await write('src/card/Card.ts', "import './card.module.css';\n");
    await write('src/card/card.module.css', '.card { color: red; }\n');
    await opened();
    await loadStyles('src/card/card.module.css');
    await change('src/components.ts', 'export const fragmentComponents = {};\n');

    expect(await reloadsOf([['src/card/Card.ts'], ['src/card/card.module.css']])).toEqual([]);
  });

  it('keeps a library waiting while a stylesheet or data file in use is saved', async () => {
    await write('src/Callout.ts', `import './callout.module.css';\nimport './tokens';\n${CALLOUT}`);
    await write('src/callout.module.css', '.callout { color: red; }\n');
    await write('src/tokens.ts', 'export {};\n');
    await write('src/tokens.yaml', 'color: red\n');
    await opened();
    await loadStyles('src/callout.module.css');
    await change('src/components.ts', `import 'late';\n${COMPONENTS}`);

    expect(await change('src/callout.module.css', '.callout { color: blue; }\n')).toEqual([]);
    expect(await change('src/tokens.yaml', 'color: blue\n')).toEqual([]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["import './badge.module.css';\nimport 'late';\n", 'export const helper = 1;\n'],
    ["import 'late';\n", 'export const helper = 1;\n'],
    ["import './badge.module.css';\n", "export { late as helper } from 'late';\n"],
  ])('keeps a library waiting while a file behind a React component is saved or deleted: %j', async (added, helper) => {
    // React refresh ends each component with such a line: Vite then has the browser load the component again by itself.
    const badge = "import './helper';\nexport const Badge = () => null;\nimport.meta.hot.accept(() => {});\n";
    await write('src/components.ts', `export { Badge } from './Badge';\n${COMPONENTS}`);
    await write('src/Badge.ts', `import './badge.module.css';\n${badge}`);
    await write('src/helper.ts', "import './tokens';\nexport const helper = 1;\n");
    await write('src/tokens.ts', 'export {};\n');
    await write('src/tokens.yaml', 'color: red\n');
    await write('src/badge.module.css', '.badge { color: red; }\n');
    await opened();
    await loadStyles('src/badge.module.css');
    await change('src/helper.ts', `import './tokens';\n${helper}`);
    expect(await change('src/Badge.ts', added + badge)).toEqual([]);

    expect(await change('src/tokens.yaml', 'color: blue\n')).toEqual([]);
    expect(await change('src/badge.module.css', '.badge { color: blue; }\n')).toEqual([]);
    expect(await change('src/badge.module.css')).toEqual([]);
    expect(sent).toEqual([]);
    expect(bundledAnew()).not.toContain('late');
  });

  it("brings a component's own stylesheet to an open editor", async () => {
    await write('src/Callout.ts', `import './callout.module.css';\n${CALLOUT}import.meta.hot.accept(() => {});\n`);
    await write('src/callout.module.css', '.callout { color: red; }\n');
    await opened();
    await loadStyles('src/callout.module.css');

    expect(await change('src/callout.module.css', '.callout { color: blue; }\n')).toContain('/src/Callout.ts');
  });

  it('leaves the changes of a plain stylesheet to Vite, which replaces only the styles', async () => {
    await write('src/Callout.ts', `import './callout.css';\n${CALLOUT}`);
    await write('src/callout.css', '.callout { color: red; }\n');
    await opened();
    await loadStyles('src/callout.css');

    expect(await change('src/callout.css', '.callout { color: blue; }\n')).toEqual(['/src/callout.css']);
  });

  it.each(['callout.css', 'callout.module.css'])(
    "brings the site's stylesheet to an open site page, also when a component's %s refers to it",
    async (styles) => {
      const callout = `import './${styles}';\n${CALLOUT}`;
      const card = 'export const Card = () => null;\nimport.meta.hot.accept(() => {});\n';
      const global = "@source './Card.ts';\n@source './Callout.ts';\n";
      await write('src/Callout.ts', callout);
      await write(`src/${styles}`, "@reference './global.css';\n.callout { color: red; }\n");
      await write('src/Card.ts', card);
      await write('src/global.css', global);
      // Astro loads both on the site page by a script tag each: no module imports them.
      await loadStyles('src/global.css');
      await server.environments.client.transformRequest('/src/Card.ts');
      await opened();
      await loadStyles(`src/${styles}`);

      expect(await change('src/Card.ts', `${card}// A new class.\n`)).toContain('/src/global.css');
      expect(await change('src/Callout.ts', `${callout}// A new class.\n`)).toContain('/src/global.css');
      expect(await change('src/global.css', `${global}:root { color: red; }\n`)).toContain('/src/global.css');

      // Also while the component waits for a library, or has a mistake in it.
      await change('src/Callout.ts', `import 'late';\n${callout}`);
      expect(await change('src/global.css', `${global}:root { color: blue; }\n`)).toContain('/src/global.css');
      expect(bundledAnew()).not.toContain('late');
      await change('src/Callout.ts', `${callout}export const = 1;\n`);
      const updated = await change('src/global.css', `${global}:root { color: green; }\n`);
      expect(updated).toContain('/src/global.css');
      expect(updated).not.toContain('/editor.js');
    },
  );

  it('keeps a library waiting whose types a component already imports without saying so', async () => {
    const typed = "import { late } from 'late';\nexport const Badge = (_: typeof late) => null;\n";
    await write('src/components.ts', `export { Badge } from './Badge';\n${COMPONENTS}`);
    await write('src/Badge.tsx', typed);
    await opened();

    expect(await change('src/Badge.tsx', `${typed}// Changed.\n`)).toEqual(['/editor.js']);
    expect(await change('src/Badge.tsx', `${typed}export const used = <late.Part />;\n`)).toEqual([]);
    expect(sent).toEqual([]);
    expect(bundledAnew()).not.toContain('late');
  });

  it('loads a component whose stylesheet watches files by a pattern, and one whose script watches a data file', async () => {
    await write('src/Callout.ts', `import './callout.css';\nimport './tokens';\n${CALLOUT}`);
    await write('src/tokens.ts', 'export {};\n');
    await write('src/tokens.yaml', 'color: red\n');
    await write('src/callout.css', '.callout { color: red; }\n');

    expect(await opened()).toContain('/src/components.ts');
  });
});
