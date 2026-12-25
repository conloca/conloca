import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { $ } from 'bun';

const PACKAGES_DIR = join(import.meta.dir, '..', '..');
const NAMES = ['astro-cms', 'cli', 'cloud-astro', 'cms-spa', 'content-api', 'content-api-client', 'mdx', 'ui'];

interface Release {
  version: string;
  dist: { tarball: string; integrity: string };
}

interface Packument {
  'dist-tags': { latest: string };
  versions: Record<string, Release>;
}

/** The version of each package in the last release on npm. A package npm does not know yet has none. */
const lastRelease = new Map<string, string>();
/** The version of each package in this build, and in a build after it. */
const thisRelease = new Map<string, string>();
const nextRelease = new Map<string, string>();
const tarballs = new Map<string, string>();
const packuments = new Map<string, string>();
let parent = '';
/** The registry npm uses here, without the slash at its end. */
let upstream = '';
let registry: Bun.Server<undefined>;

/** Runs `command` and answers what it printed. A failure shows that too: the shell's own error keeps it back. */
async function outputOf(command: Bun.$.ShellPromise): Promise<string> {
  const { exitCode, stdout, stderr } = await command.quiet().nothrow();
  const output = `${stdout.toString()}${stderr.toString()}`;
  if (exitCode !== 0) throw new Error(`The command ended with exit code ${exitCode} and printed:\n${output}`);
  return output;
}

/** `version` with its patch number raised by `by`, as a release. */
function raised(version: string, by: number): string {
  const [major, minor, patch] = version.split('-')[0].split('.').map(Number);
  return `${major}.${minor}.${patch + by}`;
}

/**
 * Reads what npm holds for `name` and picks the versions to pack it under, counted from the last release. The version
 * in the repository will not do: right after a release it is older than what npm has.
 */
async function readPackument(name: string): Promise<Packument> {
  const response = await fetch(`${upstream}/@conloca%2f${name}`);
  if (response.status === 404) {
    // Not on npm yet, so nothing there is newer than the repository.
    const { version } = await Bun.file(join(PACKAGES_DIR, name, 'package.json')).json();
    thisRelease.set(name, version);
    nextRelease.set(name, raised(version, 1));
    return { 'dist-tags': { latest: version }, versions: {} };
  }
  if (!response.ok) throw new Error(`npm answered ${response.status} for @conloca/${name}`);
  const packument: Packument = JSON.parse(await response.text());
  const { latest } = packument['dist-tags'];
  lastRelease.set(name, latest);
  thisRelease.set(name, raised(latest, 1));
  nextRelease.set(name, raised(latest, 2));
  return packument;
}

/** Packs `name` as it stands and lists it as this release and as the next one, on top of what npm holds. */
async function publishLocally(name: string, packument: Packument): Promise<void> {
  const folder = join(parent, 'packed', name);
  const path = join(folder, 'package', 'package.json');
  await mkdir(folder, { recursive: true });
  await $`bun pm pack --filename ${join(folder, 'packed.tgz')} --ignore-scripts --quiet`
    .cwd(join(PACKAGES_DIR, name))
    .quiet();
  await $`tar -xf packed.tgz`.cwd(folder).quiet();
  const packed = await readFile(path, 'utf8');
  for (const versions of [thisRelease, nextRelease]) {
    const manifest = JSON.parse(packed, (key, value) => {
      const version = key.startsWith('@conloca/') ? versions.get(key.slice('@conloca/'.length)) : undefined;
      // A range of a sibling: keeps what stands before the packed version, such as `^`.
      return version !== undefined && typeof value === 'string' ? value.replace(/\d.*/, version) : value;
    });
    manifest.version = versions.get(name);
    const file = `${name}-${manifest.version}.tgz`;
    const tarball = join(folder, file);
    // oxlint-disable-next-line no-await-in-loop -- both releases are packed from the one folder.
    await writeFile(path, JSON.stringify(manifest, null, 2));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await $`tar -czf ${tarball} package`.cwd(folder).quiet();
    tarballs.set(`/tarballs/${file}`, tarball);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const bytes = await Bun.file(tarball).bytes();
    const integrity = `sha512-${new Bun.CryptoHasher('sha512').update(bytes).digest('base64')}`;
    packument.versions[manifest.version] = {
      ...manifest,
      dist: { tarball: `${registry.url}tarballs/${file}`, integrity },
    };
  }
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
      const tarball = tarballs.get(path);
      if (tarball !== undefined) return new Response(Bun.file(tarball));
      const packument = packuments.get(path);
      if (packument !== undefined) return new Response(packument, { headers: { 'content-type': 'application/json' } });
      return Response.redirect(`${upstream}${new URL(request.url).pathname}`);
    },
  });
  // Every version first: a packed manifest names those of its siblings.
  const held = await Promise.all(NAMES.map(readPackument));
  await Promise.all(NAMES.map((name, index) => publishLocally(name, held[index])));
}, 120_000);

afterAll(async () => {
  await registry.stop(true);
  await rm(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}, 120_000);

test.each<[string, string[]]>([
  ['a new site', []],
  ['a site that lists every package', ['cloud-astro', 'cms-spa', 'content-api-client', 'mdx']],
])(
  'npm moves %s from the last release to this one, and on to the next',
  async (label, extra) => {
    const site = join(parent, label.replaceAll(' ', '-'));
    // A site cannot list a package that the last release did not have yet.
    const listed = extra.filter((name) => lastRelease.has(name));
    const env = {
      ...process.env,
      npm_config_registry: registry.url.href,
      npm_config_audit: 'false',
      // Its own cache: npx keeps what it ran, and would leave this build behind as the user's `@conloca/cli`.
      npm_config_cache: join(parent, 'npm-cache'),
    };
    await outputOf(
      $`npx -y @conloca/cli@${lastRelease.get('cli')} create ${site} --pm npm --no-install --no-git --json`
        .cwd(parent)
        .env(env),
    );
    const path = join(site, 'package.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    for (const name of listed) manifest.dependencies[`@conloca/${name}`] = lastRelease.get(name);
    await writeFile(path, JSON.stringify(manifest, null, 2));
    await outputOf($`npm install`.cwd(site).env(env));

    // The second move finds what this build does to the update after it: the CLI's packages pinned as peers, for one,
    // let a site move here and then hold it here.
    for (const release of [thisRelease, nextRelease]) {
      // oxlint-disable-next-line no-await-in-loop -- one site, moved twice.
      const upgrade = await outputOf($`npx -y @conloca/cli@${release.get('cli')} upgrade`.cwd(site).env(env));
      expect(upgrade).not.toContain('ERESOLVE');

      // oxlint-disable-next-line no-await-in-loop -- as above.
      const lock = JSON.parse(await readFile(join(site, 'package-lock.json'), 'utf8')).packages;
      const installed = Object.entries<{ version?: string }>(lock)
        .filter(([key]) => key.includes('node_modules/@conloca/'))
        .map(([key, entry]) => [key, entry.version]);
      // One copy of each, at the new release: a second copy would sit under another package's node_modules.
      const expected = NAMES.filter((name) => name !== 'cloud-astro' || listed.includes(name)).map((name) => [
        `node_modules/@conloca/${name}`,
        release.get(name),
      ]);
      expect(installed).toEqual(expected);
    }
  },
  300_000,
);
