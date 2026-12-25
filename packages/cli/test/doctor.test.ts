import { describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invalidLocaleMessage } from '@conloca/content-api/content-path';
import { $ } from 'bun';

const CLI = join(import.meta.dir, '..', 'dist', 'conloca.js');

const VALID_SITES = JSON.stringify({
  sites: { default: { locales: ['en'], defaultLocale: 'en' } },
  globalLocales: ['en'],
});

const VALID_PAGE = JSON.stringify({
  id: 'home',
  type: 'puck',
  created: '2026-01-01T00:00:00.000Z',
  modified: '2026-01-01T00:00:00.000Z',
  meta: { title: 'Home' },
  content: {},
});

async function makeProject(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await Bun.write(join(dir, 'content', 'sites.json'), VALID_SITES);
  await Bun.write(join(dir, 'content', 'default', 'pages', 'home.en.vxjson'), VALID_PAGE);
  return dir;
}

describe('conloca doctor', () => {
  test.each([
    { locales: [42], defaultLocale: 'en', globalLocales: ['en'] },
    { locales: [''], defaultLocale: 'en', globalLocales: ['en'] },
    { locales: ['en'], defaultLocale: 'fr', globalLocales: ['en'] },
    { locales: ['en'], defaultLocale: 'en', globalLocales: [null] },
  ])('invalid locale settings produce a sites.json error: %j', async (settings) => {
    const dir = await makeProject('conloca-doctor-locales-');
    try {
      const { globalLocales, ...site } = settings;
      await Bun.write(join(dir, 'content', 'sites.json'), JSON.stringify({ sites: { default: site }, globalLocales }));
      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      const report = JSON.parse(result.stdout.toString());
      expect(report.ok).toBe(false);
      expect(report.problems).toContainEqual(expect.objectContaining({ check: 'C3', level: 'error' }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a declared locale no content file can carry fails sites.json with the message creating a page gives', async () => {
    const dir = await makeProject('conloca-doctor-locale-grammar-');
    try {
      await Bun.write(
        join(dir, 'content', 'sites.json'),
        JSON.stringify({
          sites: { default: { locales: ['en', 'pt-br'], defaultLocale: 'en' } },
          globalLocales: ['en', 'pt-br', 'zh-Hans'],
        }),
      );
      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      const report = JSON.parse(result.stdout.toString());
      const problems = report.problems as { check: string; level: string; message: string }[];
      expect(problems.filter((problem) => problem.check === 'C3')).toEqual([
        expect.objectContaining({ level: 'error', message: invalidLocaleMessage('pt-br') }),
        expect.objectContaining({ level: 'error', message: invalidLocaleMessage('zh-Hans') }),
      ]);
      // The rest of sites.json is still usable: the en page indexes under its site.
      expect(problems.filter((problem) => problem.check !== 'C3')).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('doctor --help describes doctor and its read-only nature', async () => {
    const result = await $`${CLI} doctor --help`.quiet();
    expect(result.stdout.toString()).toContain('conloca doctor');
    expect(result.stdout.toString()).toContain('--json');
    expect(result.exitCode).toBe(0);
  });

  test('passes on a healthy project and exits 0', async () => {
    const dir = await makeProject('conloca-doctor-ok-');
    try {
      const result = await $`${CLI} doctor ${dir}`.quiet();
      const output = result.stdout.toString();
      expect(output).toContain('C3');
      expect(output).toContain('C4');
      expect(output).toContain('C12');
      expect(output).toContain('No problems');
      expect(result.exitCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('missing sites.json is an error naming the expected path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'conloca-doctor-nosites-'));
    try {
      const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toContain(join(dir, 'content', 'sites.json'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a site entry without defaultLocale or locales is an error', async () => {
    const dir = await makeProject('conloca-doctor-badsite-');
    try {
      await Bun.write(
        join(dir, 'content', 'sites.json'),
        JSON.stringify({
          sites: { default: { locales: ['en'] }, other: { defaultLocale: 'en' } },
          globalLocales: ['en'],
        }),
      );
      const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      const output = result.stdout.toString();
      expect(output).toContain('defaultLocale');
      expect(output).toContain('locales');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a listed site without a pages directory is an error naming the path', async () => {
    const dir = await makeProject('conloca-doctor-nopages-');
    try {
      await rm(join(dir, 'content', 'default', 'pages'), { recursive: true });
      const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toContain(join(dir, 'content', 'default', 'pages'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('an on-disk site directory missing from sites.json is a warning, not an error', async () => {
    const dir = await makeProject('conloca-doctor-unlisted-');
    try {
      await Bun.write(join(dir, 'content', 'unlisted', 'pages', '.gitkeep'), '');
      const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(0);
      const output = result.stdout.toString();
      expect(output).toContain('unlisted');
      expect(output).toContain('sites.json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('broken content files fail the run, are named, and stay byte-identical on disk', async () => {
    const dir = await makeProject('conloca-doctor-broken-');
    const pagesDir = join(dir, 'content', 'default', 'pages');
    try {
      // One file per way the legacy loader would have "helped": unparseable
      // JSON, non-canonical field order it would rewrite, and a missing
      // locale suffix it would fix by renaming the file.
      await Bun.write(join(pagesDir, 'broken.en.vxjson'), 'THIS IS NOT JSON');
      await Bun.write(join(pagesDir, 'legacy.en.vxjson'), '{"content":{},"id":"legacy","meta":{"title":"L"}}');
      await Bun.write(join(pagesDir, 'nolocale.vxjson'), '{"id":"nolocale"}');

      const filesBefore = (await readdir(pagesDir)).sort();
      const bytesBefore = new Map<string, string>();
      for (const file of filesBefore) {
        bytesBefore.set(file, (await readFile(join(pagesDir, file))).toString('hex'));
      }

      const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      const output = result.stdout.toString();
      expect(output).toContain('broken.en.vxjson');
      expect(output).toContain('nolocale.vxjson');

      // Read-only proof: same files, same bytes, nothing renamed or repaired.
      const filesAfter = (await readdir(pagesDir)).sort();
      expect(filesAfter).toEqual(filesBefore);
      for (const file of filesAfter) {
        expect((await readFile(join(pagesDir, file))).toString('hex')).toBe(bytesBefore.get(file) as string);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('--json prints a single JSON object and nothing else on stdout', async () => {
    const dir = await makeProject('conloca-doctor-json-');
    try {
      await Bun.write(join(dir, 'content', 'default', 'pages', 'broken.en.vxjson'), 'THIS IS NOT JSON');
      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);

      const report = JSON.parse(result.stdout.toString());
      expect(report.ok).toBe(false);
      const problem = report.problems.find((entry: { path?: string }) => entry.path?.includes('broken.en.vxjson'));
      expect(problem).toMatchObject({ check: 'C12', level: 'error' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a data entry of any size is healthy, and a broken one of the same size is reported', async () => {
    const dir = await makeProject('conloca-doctor-large-data-');
    try {
      const entry = JSON.stringify({ id: 'long', type: 'json', data: { text: 'x'.repeat(8000) } });
      const posts = join(dir, 'content', 'data', 'posts');
      await Bun.write(join(posts, 'long.en.json'), entry);
      const healthy = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(JSON.parse(healthy.stdout.toString())).toEqual({ ok: true, problems: [] });
      expect(await readFile(join(posts, 'long.en.json'), 'utf8')).toBe(entry);

      await Bun.write(join(posts, 'broken.en.json'), entry.slice(0, -1));
      const broken = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(JSON.parse(broken.stdout.toString()).problems).toEqual([
        expect.objectContaining({ check: 'C12', level: 'error', path: join(posts, 'broken.en.json') }),
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('files without an id are healthy and stay as written; a .vxjson file under data is reported', async () => {
    const dir = await makeProject('conloca-doctor-no-id-');
    try {
      const content = join(dir, 'content');
      const visual = '{"type":"puck","meta":{"title":"By hand"},"content":{}}';
      const files = {
        [join(content, 'default', 'pages', 'by-hand.en.vxjson')]: visual,
        [join(content, 'fragments', 'blocks', 'one.en.mdx')]: '---\ntitle: One\n---\n\nOne.\n',
        [join(content, 'fragments', 'blocks', 'two.en.mdx')]: '---\ntitle: Two\n---\n\nTwo.\n',
        [join(content, 'data', 'authors', 'ada.en.json')]: '{"data":{"name":"Ada"}}',
        [join(content, 'data', 'authors', 'bob.en.json')]: '{"data":{"name":"Bob"}}',
      };
      await Promise.all(Object.entries(files).map(([path, source]) => Bun.write(path, source)));
      const healthy = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(JSON.parse(healthy.stdout.toString())).toEqual({ ok: true, problems: [] });

      const misplaced = join(content, 'data', 'authors', 'eve.en.vxjson');
      files[misplaced] = '{"data":{"name":"Eve"}}';
      await Bun.write(misplaced, files[misplaced]);
      const reported = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(JSON.parse(reported.stdout.toString()).problems).toEqual([
        expect.objectContaining({ check: 'C12', level: 'error', path: misplaced }),
      ]);
      const paths = Object.keys(files);
      expect(await Promise.all(paths.map((path) => readFile(path, 'utf8')))).toEqual(Object.values(files));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('--json reports ok with no problems on a healthy project', async () => {
    const dir = await makeProject('conloca-doctor-json-ok-');
    try {
      const result = await $`${CLI} doctor --json ${dir}`.quiet();
      expect(JSON.parse(result.stdout.toString())).toEqual({ ok: true, problems: [] });
      expect(result.exitCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a path already named content is used as the content root directly', async () => {
    const dir = await makeProject('conloca-doctor-contentpath-');
    try {
      const result = await $`${CLI} doctor ${join(dir, 'content')}`.quiet();
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain('No problems');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('the path argument defaults to the current directory', async () => {
    const dir = await makeProject('conloca-doctor-cwd-');
    try {
      const result = await $`${CLI} doctor`.cwd(dir).quiet();
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain('No problems');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C16 warns once about dependency and build folders Git tracks at the project root', async () => {
    const dir = await makeProject('conloca-doctor-c16-');
    try {
      await Bun.write(join(dir, 'dist', 'index.html'), '<h1>Built</h1>\n');
      await Bun.write(join(dir, 'node_modules', 'pkg', 'index.js'), 'export {};\n');
      await Bun.write(join(dir, '.astro', 'x'), 'generated\n');
      await Bun.write(join(dir, 'src', 'dist', 'x'), 'kept\n');
      // -f: a developer's global excludes file must not hide these folders from the index.
      await $`git init -q && git add -A -f`.cwd(dir).quiet();

      const result = await $`${CLI} doctor --json ${dir}`.quiet();
      const report = JSON.parse(result.stdout.toString());
      expect(report.ok).toBe(true);
      expect(report.problems).toEqual([
        {
          check: 'C16',
          level: 'warn',
          message:
            "Git tracks node_modules/, dist/ and .astro/ — these folders usually don't belong in Git. To stop tracking them, run git rm -r --cached node_modules dist .astro and add them to .gitignore.",
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C16 passes when Git ignores those folders', async () => {
    const dir = await makeProject('conloca-doctor-c16-ignored-');
    try {
      await Bun.write(join(dir, '.gitignore'), 'node_modules/\ndist/\n');
      await Bun.write(join(dir, 'dist', 'index.html'), '<h1>Built</h1>\n');
      await Bun.write(join(dir, 'node_modules', 'pkg', 'index.js'), 'export {};\n');
      await $`git init -q && git add -A`.cwd(dir).quiet();

      const result = await $`${CLI} doctor ${dir}`.quiet();
      expect(result.stdout.toString()).toContain('✓ C16 dependency and build folders are not committed');
      expect(result.stdout.toString()).toContain('No problems');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C16 is skipped outside a Git repository', async () => {
    const dir = await makeProject('conloca-doctor-c16-nogit-');
    try {
      const result = await $`${CLI} doctor ${dir}`.quiet();
      expect(result.stdout.toString()).toContain(
        '- C16 dependency and build folders are not committed (skipped: not a git repository)',
      );
      expect(result.exitCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
