import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { PackageManager } from '../src/lib/package-manager.js';
import { compareVersions, conlocaDependencies, newerVersionNotice, versionFloor } from '../src/lib/versions.js';
import { type LocalRegistry, startRegistry } from './local-registry.js';

describe('compareVersions', () => {
  test('orders releases and prereleases by semver', () => {
    expect(compareVersions('0.2.3', '0.2.4')).toBeLessThan(0);
    expect(compareVersions('0.2.4-next.0', '0.2.4')).toBeLessThan(0);
    expect(compareVersions('0.2.4-next.10', '0.2.4-next.9')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.2.4', '0.2.4')).toBe(0);
  });
});

describe('newerVersionNotice', () => {
  let answer: () => Response | Promise<Response>;
  let registry: LocalRegistry;

  beforeEach(() => {
    answer = () => Response.json({ version: '0.4.8' });
    registry = startRegistry(() => answer());
  });
  afterEach(async () => {
    mock.restore();
    await registry.stop();
  });

  test.each<[PackageManager, string]>([
    ['npm', 'npx'],
    ['bun', 'bunx'],
    ['pnpm', 'pnpm dlx'],
    ['yarn', 'npx'],
  ])('names the new version and the command for %s, asking npm for nothing else', async (pm, dlx) => {
    expect(await newerVersionNotice('0.4.7', pm, ['create', 'my-site'])).toBe(
      `Conloca 0.4.8 is out, this is 0.4.7. To use the new one: ${dlx} @conloca/cli@0.4.8 create my-site`,
    );
    expect(registry.asked).toEqual(['/@conloca/cli/latest']);
  });

  test.each([
    ['0.4.8-next.0', true],
    ['0.4.8', false],
    ['0.4.9', false],
    ['0.4.9-next.0', false],
  ])('as %s with 0.4.8 out, speaks: %s', async (ours, speaks) => {
    expect((await newerVersionNotice(ours, 'npm', ['upgrade'])) !== null).toBe(speaks);
  });

  test.each<[string, () => Response]>([
    ['a 404', () => Response.json({ version: '0.4.8' }, { status: 404 })],
    ['no JSON', () => new Response('<html>Sign in</html>')],
    ['JSON without a version', () => Response.json({ error: 'x' })],
    ['JSON that is no object', () => Response.json(null)],
    ['a version that is none', () => Response.json({ version: '0.4.8 && echo x' })],
  ])('says nothing when npm answers %s', async (_label, reply) => {
    answer = reply;
    expect(await newerVersionNotice('0.4.7', 'npm', ['upgrade'])).toBeNull();
  });

  test.each<[string, () => Response | Promise<Response>]>([
    ['never answers', () => new Promise<Response>(() => {})],
    [
      'stops halfway',
      () => new Response(new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode('{')) })),
    ],
  ])('stops waiting after one second when npm %s', async (_label, reply) => {
    answer = reply;
    const started = performance.now();
    expect(await newerVersionNotice('0.4.7', 'npm', ['upgrade'])).toBeNull();
    expect(performance.now() - started).toBeWithin(900, 3000);
  });

  test('says nothing without a network', async () => {
    const closed = process.env.npm_config_registry;
    await registry.stop();
    registry = startRegistry(() => answer());
    process.env.npm_config_registry = closed;
    expect(await newerVersionNotice('0.4.7', 'npm', ['upgrade'])).toBeNull();
  });

  test('asks a registry that sits in a folder', async () => {
    process.env.npm_config_registry += 'api/npm';
    expect(await newerVersionNotice('0.4.7', 'npm', ['upgrade'])).not.toBeNull();
    expect(registry.asked).toEqual(['/api/npm/@conloca/cli/latest']);
  });

  test('asks the public registry when none is set', async () => {
    delete process.env.npm_config_registry;
    const asked = spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ version: '0.4.8' }));
    expect(await newerVersionNotice('0.4.7', 'npm', ['upgrade'])).not.toBeNull();
    expect(asked.mock.calls.map(([url]) => url)).toEqual(['https://registry.npmjs.org/@conloca/cli/latest']);
  });
});

describe('versionFloor', () => {
  test('reads the version a range starts from', () => {
    expect(versionFloor('^0.2.1')).toBe('0.2.1');
    expect(versionFloor('~0.2.4-next.0')).toBe('0.2.4-next.0');
    expect(versionFloor('>=0.2.0 <0.3.0')).toBe('0.2.0');
  });

  test('has no floor for a tag', () => {
    expect(versionFloor('latest')).toBeNull();
    expect(versionFloor('*')).toBeNull();
  });
});

describe('conlocaDependencies', () => {
  test('lists every Conloca entry with the section it sits in', () => {
    const manifest = {
      dependencies: { '@conloca/astro-cms': '^0.2.1', astro: '^7.3.1' },
      devDependencies: { '@conloca/cli': '0.2.1' },
    };
    expect(conlocaDependencies(manifest)).toEqual([
      { section: 'dependencies', name: '@conloca/astro-cms', spec: '^0.2.1' },
      { section: 'devDependencies', name: '@conloca/cli', spec: '0.2.1' },
    ]);
  });
});
