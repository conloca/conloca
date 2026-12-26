import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

test('an open editor finds its lazy screens again after Vite bundled a dependency it met late', async () => {
  // `late` shares a module with the editor's lazy screen, so bundling it renames that screen's file.
  const files = {
    'index.html': '<script type="module" src="/a.js"></script>',
    'a.js': "import { open } from 'editor'; open();",
    'b.js': "import { a } from 'late'; console.log(a);",
    'node_modules/editor/package.json': '{"name":"editor","type":"module","main":"index.js"}',
    'node_modules/editor/index.js': "export const open = () => import('./lazy.js');",
    'node_modules/editor/lazy.js': "import { a } from 'shared'; export const lazy = a;",
    'node_modules/shared/package.json': '{"name":"shared","type":"module","main":"index.js"}',
    'node_modules/shared/index.js': "export const a = { text: 'shared' };",
    'node_modules/late/package.json': '{"name":"late","type":"module","main":"index.js"}',
    'node_modules/late/index.js': "export { a } from 'shared';",
  };
  const root = await realpath(await mkdtemp(join(tmpdir(), 'conloca-dep-optimizer-')));
  await Promise.all(
    Object.entries(files).map(async ([name, text]) => {
      const file = join(root, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, text);
    }),
  );

  const listening = Promise.withResolvers<string>();
  const server = Bun.spawn(
    [process.execPath, '--conditions=production', join(import.meta.dir, 'fixtures', 'dep-optimizer-server.ts'), root],
    {
      cwd: join(import.meta.dir, '..'),
      stdout: 'inherit',
      stderr: 'inherit',
      ipc: (address: string) => listening.resolve(address),
      onExit: (_child, code) => listening.reject(new Error(`the dev server exited with ${code}`)),
    },
  );
  try {
    const origin = await listening.promise;
    // Bun's own fetch: the shared setup replaces the global one with a simulated browser's.
    const get = (path: string) => Bun.fetch(new URL(path, origin));
    /** The address `path`'s code imports `name` from, as a browser resolves it. */
    const importIn = async (path: string, name: string) => {
      const found = new RegExp(`["']([^"']*/${name}[^"'/]*\\.js[^"']*)["']`).exec(await (await get(path)).text())?.[1];
      if (found === undefined) throw new Error(`${path} imports no ${name}`);
      return new URL(found, new URL(path, origin)).href;
    };
    const bundled = async () =>
      Object.keys(JSON.parse(await readFile(join(root, 'node_modules/.vite/deps/_metadata.json'), 'utf8')).optimized);

    // The editor opens, but not its lazy screen: Vite answers from memory for a file it has served before.
    await get(await importIn('/a.js', 'editor'));
    // The first bundling ended without `late`; otherwise there is only one, and nothing is renamed.
    expect(await bundled()).toEqual(['editor']);

    // Vite answers for a new dependency only once it is bundled.
    await get(await importIn('/b.js', 'late'));
    expect(await bundled()).toContain('late');

    const lazy = await importIn(await importIn('/a.js', 'editor'), 'lazy');
    expect((await get(lazy)).status).toBe(200);
  } finally {
    server.kill();
    await server.exited;
    await rm(root, { recursive: true, force: true });
  }
});
