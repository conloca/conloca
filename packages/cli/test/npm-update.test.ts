import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { $ } from 'bun';

const PACKAGES_DIR = join(import.meta.dir, '..', '..');
const NAMES = ['astro-cms', 'cli', 'cloud-astro', 'cms-spa', 'content-api', 'content-api-client', 'mdx', 'ui'];

interface Release {
  version: string;
  dist: { tarball: string; integrity: string };
}

const packed = new Map<string, { version: string; tarball: string }>();
const released = new Map<string, string>();
const packuments = new Map<string, string>();
let parent = '';
/** The registry npm uses here, without the slash at its end. */
let upstream = '';
let registry: Bun.Server<undefined>;

/** Packs `name` as it stands and lists it as `latest` on top of what npm holds. */
async function publishLocally(name: string): Promise<void> {
  const tarball = join(parent, `${name}.tgz`);
  await $`bun pm pack --filename ${tarball} --ignore-scripts --quiet`.cwd(join(PACKAGES_DIR, name)).quiet();
  const manifest = await $`tar -xOf ${tarball} package/package.json`.json();
  const response = await fetch(`${upstream}/@conloca%2f${name}`);
  if (!response.ok) throw new Error(`npm answered ${response.status} for @conloca/${name}`);
  const packument: { 'dist-tags': { latest: string }; versions: Record<string, Release> } = JSON.parse(
    await response.text(),
  );
  released.set(name, packument['dist-tags'].latest);
  packed.set(name, { version: manifest.version, tarball });
  const integrity = `sha512-${new Bun.CryptoHasher('sha512').update(await Bun.file(tarball).bytes()).digest('base64')}`;
  packument.versions[manifest.version] = {
    ...manifest,
    dist: { tarball: `${registry.url}tarballs/${name}`, integrity },
  };
  packument['dist-tags'].latest = manifest.version;
  packuments.set(`/@conloca/${name}`, JSON.stringify(packument));
}

beforeAll(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'conloca-npm-update-')));
  // npm looks for a package.json in the folders above when a site has none: stop it here.
  await writeFile(join(parent, 'package.json'), '{"private":true}\n');
  upstream = (await $`npm config get registry`.cwd(parent).text()).trim().replace(/\/$/, '');
  registry = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      const tarball = packed.get(path.replace('/tarballs/', ''))?.tarball;
      if (tarball !== undefined) return new Response(Bun.file(tarball));
      const packument = packuments.get(path);
      if (packument !== undefined) return new Response(packument, { headers: { 'content-type': 'application/json' } });
      return Response.redirect(`${upstream}${new URL(request.url).pathname}`);
    },
  });
  await Promise.all(NAMES.map(publishLocally));
}, 120_000);

afterAll(async () => {
  await registry.stop(true);
  await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 60_000);

test.each([
  ['a new site', []],
  ['a site that lists every package', ['cloud-astro', 'cms-spa', 'content-api-client', 'mdx']],
])(
  'npm moves %s from the last release to this one',
  async (label, extra) => {
    const site = join(parent, label.replaceAll(' ', '-'));
    const env = {
      ...process.env,
      npm_config_registry: registry.url.href,
      npm_config_audit: 'false',
      // Its own cache: npx keeps what it ran, and would leave this build behind as the user's `@conloca/cli@latest`.
      npm_config_cache: join(parent, 'npm-cache'),
    };
    await $`npx -y @conloca/cli@${released.get('cli')} create ${site} --pm npm --no-install --no-git --json`
      .cwd(parent)
      .env(env)
      .quiet();
    const path = join(site, 'package.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    for (const name of extra) manifest.dependencies[`@conloca/${name}`] = released.get(name);
    await writeFile(path, JSON.stringify(manifest, null, 2));
    await $`npm install`.cwd(site).env(env).quiet();

    const upgrade = await $`npx -y @conloca/cli@latest upgrade`.cwd(site).env(env).quiet().nothrow();
    expect(`${upgrade.stdout.toString()}${upgrade.stderr.toString()}`).not.toContain('ERESOLVE');
    expect(upgrade.exitCode).toBe(0);

    const lock = JSON.parse(await readFile(join(site, 'package-lock.json'), 'utf8')).packages;
    const installed = Object.entries<{ version?: string }>(lock)
      .filter(([key]) => key.includes('node_modules/@conloca/'))
      .map(([key, entry]) => [key, entry.version]);
    // One copy of each, at this release: a second copy would sit under another package's node_modules.
    const expected = NAMES.filter((name) => name !== 'cloud-astro' || extra.includes(name)).map((name) => [
      `node_modules/@conloca/${name}`,
      packed.get(name)?.version,
    ]);
    expect(installed).toEqual(expected);
  },
  300_000,
);
