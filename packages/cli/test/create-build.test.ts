import { afterAll, afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { $, type Subprocess } from 'bun';
import { readCliManifest } from '../src/lib/project-template.js';

const CLI = join(import.meta.dir, '..', 'dist', 'conloca.js');
const REPO_ROOT = join(import.meta.dir, '..', '..', '..');

/**
 * A created project borrows the example site's install instead of hitting npm: the two carry the
 * same dependency set (project-template.test.ts keeps the ranges equal) and `@conloca/*` resolves
 * to this repo's built packages.
 */
const EXAMPLE_NODE_MODULES = join(REPO_ROOT, 'example', 'website-with-cms', 'node_modules');

/**
 * Projects are created inside the repo rather than in os.tmpdir(). From a temp directory the
 * relative path back to the workspace packages climbs to the filesystem root, and Astro re-roots
 * that id onto the project — `<project>/Users/.../page-handler.astro` — so the build dies with
 * "No cached compile metadata found". A real project resolves `@conloca/*` inside its own
 * node_modules and never takes that path. `tmp/` is gitignored.
 */
const SCRATCH = join(REPO_ROOT, 'tmp');

type Server = Subprocess<'ignore', 'inherit', 'inherit'>;

function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response('') });
  const { port } = server;
  server.stop(true);
  // Only a unix-socket server reports no port; this one is bound to a TCP port by construction.
  if (port === undefined) throw new Error('Bun.serve reported no port');
  return port;
}

/** How long one request may go unanswered before it is dropped for a fresh one. */
const ATTEMPT_MS = 5_000;

async function stopServer(server: Server): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) return;
  // Forcing Node to exit mid-build would leave the compiler running in the fixture.
  server.kill();
  await server.exited;
}

function checkRunning(server: Server, phase: string): void {
  const exit = server.exitCode ?? server.signalCode;
  if (exit !== null) throw new Error(`Server exited during ${phase}: ${exit}`);
}

/** Retry transport failures only. The first HTTP result belongs to the caller, even on error. */
async function waitForServer(server: Server, url: string, deadline: number): Promise<Response> {
  const started = Date.now();
  const timedOut = (reason: string) => new Error(`${url} never answered within ${Date.now() - started}ms: ${reason}`);
  const poll = async (last = 'no time for a request'): Promise<Response> => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timedOut(last);
    checkRunning(server, url);
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(Math.min(ATTEMPT_MS, remaining)) });
    } catch (error) {
      await Bun.sleep(Math.min(250, Math.max(0, deadline - Date.now())));
      return poll(String(error));
    }
    if (Date.now() >= deadline) throw timedOut('response arrived after deadline');
    return response;
  };
  return poll();
}

/** Astro writes its dev lock after listening, including the actual port if our requested one was busy. */
async function waitForEditor(server: Server, dir: string, deadline: number): Promise<Response> {
  const started = Date.now();
  // The generated config prepares the compiler before listen. Leave room for a response even on a cold build.
  const startupDeadline = Math.min(started + 150_000, deadline);
  const lock = join(dir, '.astro', 'dev.json');
  const poll = async (): Promise<Response> => {
    if (Date.now() >= startupDeadline) throw new Error(`Astro startup timed out after ${Date.now() - started}ms`);
    checkRunning(server, 'Astro startup');
    try {
      const { pid, port } = JSON.parse(readFileSync(lock, 'utf8'));
      if (pid !== server.pid || !Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error('Expected the PID and port of the spawned Astro server');
      }
      const listening = Date.now();
      console.info(`Astro listening after ${listening - started}ms on port ${port}`);
      return waitForServer(server, `http://127.0.0.1:${port}/__cms`, Math.min(listening + 60_000, deadline));
    } catch (error) {
      // Poll the real child: its lock can be absent or still being written.
      const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
      if (!missing && !(error instanceof SyntaxError)) throw error;
      await Bun.sleep(Math.min(250, Math.max(0, startupDeadline - Date.now())));
      return poll();
    }
  };
  return poll();
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Removes a finished project and keeps removing until it stays gone. Vite's esbuild helper can
 * outlive the killed dev server and write a fresh `node_modules/.vite/deps_temp_*` after the delete
 * has already walked past, so one delete and one check is not enough: the directory has to still be
 * absent after a quiet window. The retries cover a file landing mid-walk, which would raise ENOTEMPTY.
 */
async function removeProject(parent: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await Bun.sleep(500);
    if (!(await exists(parent))) return;
  }
  throw new Error(`${parent} kept being recreated during cleanup`);
}

async function linkModules(dir: string): Promise<void> {
  // Loud failure, not a skip: the example site must be installed (bun install at the repo root).
  const entries = await readdir(EXAMPLE_NODE_MODULES);
  const modules = join(dir, 'node_modules');
  await mkdir(modules);
  await Promise.all(
    entries
      // `.bin` holds the astro launcher and has to come along; the other dot-entries are exactly
      // the caches this project must write for itself.
      .filter((entry) => !entry.startsWith('.') || entry === '.bin')
      .map((entry) => symlink(join(EXAMPLE_NODE_MODULES, entry), join(modules, entry), 'dir')),
  );
}

describe('a real site', () => {
  const servers: Server[] = [];
  const parents: string[] = [];
  afterAll(async () => {
    // Every server dies before any directory goes, so no live process can recreate one.
    await Promise.all(servers.map(stopServer));
    for (const parent of parents) {
      // One stuck removal must not strand the others.
      try {
        await removeProject(parent);
      } catch (error) {
        console.error(`could not remove ${parent}: ${String(error)}`);
      }
    }
  });

  /**
   * Scaffolds a project named `demo` and gives it a real node_modules whose entries each link into
   * the example's install. Symlinking node_modules wholesale instead would send every cache Vite and
   * Astro write — including the `deps_temp_*` scratch a dev server strands when it is killed
   * mid-prebundle — into the example's install, where nothing ever clears it. They belong to the
   * throwaway project, so that removing it removes them.
   */
  async function createProject(prefix: string): Promise<string> {
    await mkdir(SCRATCH, { recursive: true });
    const parent = await mkdtemp(join(SCRATCH, prefix));
    parents.push(parent);

    const dir = join(parent, 'demo');
    const created = await $`${CLI} create --no-install --no-git --json ${dir}`
      // Nothing answers there: a test never asks the real npm for a newer release.
      .env({ ...process.env, npm_config_registry: 'http://127.0.0.1:9' })
      .quiet();
    expect(JSON.parse(created.stdout.toString()).ok).toBe(true);
    await linkModules(dir);
    return dir;
  }

  /** A plain Astro site in a repository of its own, whose package.json already lists what connect installs. */
  async function plainSite(folder: string, srcDir: string): Promise<string> {
    await mkdir(SCRATCH, { recursive: true });
    const dir = await mkdtemp(join(SCRATCH, 'conloca-src-dir-'));
    parents.push(dir);
    const { version } = await readCliManifest();
    const dependencies = {
      '@astrojs/react': '^6.0.5',
      '@conloca/astro-cms': version,
      '@conloca/cloud-astro': version,
      '@vitejs/plugin-react': '^5.2.0',
      astro: '^7.3.1',
    };
    const files = {
      'package.json': JSON.stringify({ name: 'site', type: 'module', scripts: { build: 'astro build' }, dependencies }),
      'bun.lock': '{}\n',
      '.gitignore': 'node_modules/\ndist/\n.astro/\n.conloca/\n',
      'astro.config.mjs': `import { defineConfig } from 'astro/config';\n\nexport default defineConfig({ site: 'https://www.example.com', srcDir: '${srcDir}' });\n`,
      [join(folder, 'pages', 'index.astro')]: '<h1>Own page</h1>\n',
    };
    await Promise.all(Object.entries(files).map(([file, text]) => Bun.write(join(dir, file), text)));
    await $`git init -q`.cwd(dir);
    await linkModules(dir);
    return dir;
  }

  function startServer(dir: string, command: string[], env: Record<string, string> = {}): Server {
    const server = Bun.spawn(command, {
      cwd: dir,
      env: { ...process.env, ...env },
      stdout: 'inherit',
      stderr: 'inherit',
    });
    servers.push(server);
    return server;
  }

  test('builds with astro and serves its home page', async () => {
    const dir = await createProject('conloca-create-build-');

    const build = await $`node ${join(dir, 'node_modules', '.bin', 'astro')} build`.cwd(dir).quiet().nothrow();
    if (build.exitCode !== 0) {
      console.error(build.stdout.toString(), build.stderr.toString());
    }
    expect(build.exitCode).toBe(0);
    expect((await stat(join(dir, 'dist', 'server', 'entry.mjs'))).isFile()).toBe(true);

    const port = freePort();
    const server = startServer(dir, ['node', join(dir, 'dist', 'server', 'entry.mjs')], {
      HOST: '127.0.0.1',
      PORT: String(port),
    });

    const home = await waitForServer(server, `http://127.0.0.1:${port}/`, Date.now() + 30_000);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('Welcome to demo');

    // The editor is deliberately absent from a production build: plugin-spa injects its routes
    // only when command === 'dev', and the generated skill doc says so outright. Pinned here so
    // the 404 reads as the contract it is rather than as a regression.
    const editor = await fetch(`http://127.0.0.1:${port}/__cms`);
    expect(editor.status).toBe(404);
  }, 180_000);

  test('serves the editor on the dev server with only scaffolded content', async () => {
    const started = Date.now();
    const deadline = started + 170_000; // Reserve the last 10s for shutdown.
    const dir = await createProject('conloca-create-dev-');

    const port = freePort();
    const command = [
      'node',
      join(dir, 'node_modules', '.bin', 'astro'),
      'dev',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ];
    // Astro 7 detaches `astro dev` into a background daemon when it detects an agent environment
    // (am-i-vibing), which would make the launcher exit at once and leave a server nobody kills.
    // ASTRO_DEV_BACKGROUND is Astro's own marker for the process that IS the server: it disables
    // the detection and keeps the dev server attached to this spawn on every machine.
    const server = startServer(dir, command, { ASTRO_DEV_BACKGROUND: '1' });

    const editor = await waitForEditor(server, dir, deadline);
    expect(editor.status).toBe(200);
    expect(await editor.text()).toContain('<title>Conloca CMS</title>');
    console.info(`Scaffold served the editor after ${Date.now() - started}ms`);
  }, 180_000);

  test.each([
    ['app', './app'],
    ['', '.'],
  ])(
    'connect puts its files in %p for srcDir %p, and the site shows its pages',
    async (folder, srcDir) => {
      const dir = await plainSite(folder, srcDir);
      const connect = await $`${CLI} connect --yes`.cwd(dir).quiet().nothrow();
      expect(connect.stdout.toString()).toContain('done      build:');
      expect(connect.exitCode).toBe(0);
      expect(await exists(join(dir, folder, 'content.config.ts'))).toBe(true);
      expect(await exists(join(dir, folder, 'puck.config.tsx'))).toBe(true);
      expect(await exists(join(dir, 'src'))).toBe(false);

      await $`${CLI} page create --site default --collection pages --pathname /hello --title Hello`.cwd(dir).quiet();
      const doctor = await $`${CLI} doctor`.cwd(dir).quiet().nothrow();
      expect(doctor.stdout.toString()).toContain('✓ C1 ');
      expect(doctor.exitCode).toBe(0);

      await $`git add -A`.cwd(dir);
      const again = await $`${CLI} connect --yes`.cwd(dir).quiet().nothrow();
      expect(again.exitCode).toBe(0);
      expect((await $`git diff`.cwd(dir).quiet()).stdout.toString()).toBe('');
      expect((await $`git ls-files --others --exclude-standard`.cwd(dir).quiet()).stdout.toString()).toBe('');
      expect(await Bun.file(join(dir, 'dist', 'hello', 'index.html')).text()).toContain('<title>Hello</title>');

      const port = freePort();
      const astro = join(dir, 'node_modules', '.bin', 'astro');
      const server = startServer(dir, ['node', astro, 'dev', '--host', '127.0.0.1', '--port', String(port)], {
        ASTRO_DEV_BACKGROUND: '1',
      });
      const page = await waitForServer(server, `http://127.0.0.1:${port}/hello`, Date.now() + 60_000);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('<title>Hello</title>');
      await stopServer(server);
    },
    400_000,
  );
});

describe('waitForServer', () => {
  let server: Server;
  let dir: string;
  beforeEach(async () => {
    await mkdir(SCRATCH, { recursive: true });
    dir = await mkdtemp(join(SCRATCH, 'conloca-create-probe-'));
    server = Bun.spawn(['sleep', '60'], { stdin: 'ignore', stdout: 'inherit', stderr: 'inherit' });
  });
  afterEach(async () => {
    setSystemTime();
    await stopServer(server);
    await rm(dir, { recursive: true, force: true });
  });

  test.each([
    [99_000, 99_000, true],
    [36_500, 65_000, true],
    [36_500, 97_000, false],
    [145_000, 171_000, false],
  ])('checks startup at %ims and an editor response at %ims against both deadlines', async (listen, answer, onTime) => {
    const start = Date.now();
    const editor = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch(request) {
        setSystemTime(start + answer);
        return new Response(new URL(request.url).pathname === '/__cms' ? '<title>Conloca CMS</title>' : 'wrong route');
      },
    });
    try {
      await mkdir(join(dir, '.astro'));
      const pending = waitForEditor(server, dir, start + 170_000);
      setSystemTime(start + listen);
      writeFileSync(join(dir, '.astro', 'dev.json'), JSON.stringify({ pid: server.pid, port: editor.port }));
      if (onTime) {
        const response = await pending;
        expect(response.status).toBe(200);
        expect(await response.text()).toContain('<title>Conloca CMS</title>');
      } else {
        await rejects(pending, /never answered/);
      }
    } finally {
      await editor.stop(true);
    }
  });

  test('bounds startup without a listener', async () => {
    const start = Date.now();
    const pending = waitForEditor(server, dir, start + 170_000);
    setSystemTime(start + 151_000);
    await rejects(pending, /Astro startup timed out/);
  }, 2_000);

  test('reports a child exit instead of polling until the deadline', async () => {
    await stopServer(server);
    await rejects(waitForEditor(server, dir, Date.now() + 170_000), /exited during Astro startup/);
    await rejects(waitForServer(server, 'http://127.0.0.1/', Date.now() + 60_000), /exited during http:/);
  }, 2_000);

  test.each([404, 500, 200])('returns the first HTTP %i with the wrong body without retrying', async (status) => {
    let requests = 0;
    const editor = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => (++requests === 1 ? new Response('wrong', { status }) : new Response('<title>Conloca CMS</title>')),
    });
    try {
      const response = await waitForServer(server, `http://127.0.0.1:${editor.port}/__cms`, Date.now() + 5_000);
      expect(response.status).toBe(status);
      expect(await response.text()).toBe('wrong');
      expect(requests).toBe(1);
    } finally {
      await editor.stop(true);
    }
  });

  test('bounds a listener that never answers', async () => {
    const hanging = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Promise<Response>(() => {}),
    });
    try {
      const url = `http://127.0.0.1:${hanging.port}/__cms`;
      await rejects(waitForServer(server, url, Date.now() + 250), /never answered/);
    } finally {
      await hanging.stop(true);
    }
  }, 2_000);

  test('retries a request that hangs instead of waiting it out to the deadline', async () => {
    let requests = 0;
    // The first request is accepted and never answered; every later one is.
    const hanging = Bun.serve({
      port: 0,
      // Bun would otherwise close the hung connection after 10 s, a rescue a real dev server never gives.
      idleTimeout: 0,
      fetch: () => (++requests === 1 ? new Promise<Response>(() => {}) : new Response('up')),
    });
    try {
      const response = await waitForServer(server, `http://127.0.0.1:${hanging.port}/`, Date.now() + 3 * ATTEMPT_MS);
      expect(await response.text()).toBe('up');
      expect(requests).toBe(2);
    } finally {
      await hanging.stop(true);
    }
  }, 30_000);
});
