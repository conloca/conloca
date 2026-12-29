import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const GOOD_ASTRO_CONFIG = `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';

export default defineConfig({
  // site: 'https://example.com' — commented out on purpose: scanners must ignore comments
  integrations: [
    react(),
    conlocaCMS({
      contentRoot: './content',
      puckConfigPath: './src/puck.config.tsx',
      routing: {
        routes: {
          pages: { pattern: '/[...slug]', collection: 'pages', layout: './src/layouts/Layout.astro' },
        },
        siteName: 'default',
      },
    }),
  ],
});
`;

const WIRED_CONTENT_CONFIG = `import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';

export const collections = {
  pages: conlocaPages(),
  ...conlocaFragments(),
};
`;

const GOOD_TSCONFIG = `{
  // JSONC on purpose: doctor must tolerate comments and trailing commas
  "extends": "astro/tsconfigs/strict",
  "compilerOptions": {
    "jsx": "react-jsx",
  },
}
`;

const GOOD_PACKAGE_JSON = JSON.stringify({
  name: 'doctor-fixture-site',
  type: 'module',
  dependencies: {
    '@astrojs/react': '^4.0.0',
    '@conloca/astro-cms': '^0.1.0',
    astro: '^6.0.0',
    react: '^19.0.0',
    'react-dom': '^19.0.0',
  },
  devDependencies: {
    '@vitejs/plugin-react': '^5.0.0',
  },
});

async function makeAstroProject(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  await Bun.write(join(dir, 'content', 'sites.json'), VALID_SITES);
  await Bun.write(join(dir, 'content', 'default', 'pages', 'home.en.vxjson'), VALID_PAGE);
  await Bun.write(join(dir, 'astro.config.mjs'), GOOD_ASTRO_CONFIG);
  await Bun.write(join(dir, 'package.json'), GOOD_PACKAGE_JSON);
  await Bun.write(join(dir, 'tsconfig.json'), GOOD_TSCONFIG);
  await Bun.write(join(dir, 'src', 'content.config.ts'), WIRED_CONTENT_CONFIG);
  return dir;
}

/** An astro project whose home page stores an undeclared component and an undeclared Hero prop. */
async function makeC14Project(prefix: string): Promise<string> {
  const dir = await makeAstroProject(prefix);
  await Bun.write(
    join(dir, 'astro.config.mjs'),
    GOOD_ASTRO_CONFIG.replace("'./src/puck.config.tsx'", "'./src/puck.config.ts'"),
  );
  await Bun.write(
    join(dir, 'src', 'puck.config.ts'),
    "export default { components: { Hero: { fields: { title: { type: 'text' }, image: { type: 'text' } }, render: () => null } } };\n",
  );
  const page = JSON.parse(VALID_PAGE);
  page.content = {
    puckData: {
      root: {},
      content: [
        { type: 'Hero', props: { id: 'h', title: 'Hi', subtitel: 'x' } },
        { type: 'Missing', props: { id: 'm' } },
      ],
      zones: {},
    },
  };
  await Bun.write(join(dir, 'content', 'default', 'pages', 'home.en.vxjson'), JSON.stringify(page));
  return dir;
}

/** The site with `srcDir` as written, whose sources, a page file hiding /about and a stylesheet are in `folder`. */
async function makeSourceProject(srcDir: string, folder: string): Promise<string> {
  const dir = await makeAstroProject('conloca-astro-src-dir-');
  const config = GOOD_ASTRO_CONFIG.replaceAll('./src/', `./${folder}`).replace(
    'defineConfig({',
    `defineConfig({ output: 'server', srcDir: ${srcDir},`,
  );
  await Bun.write(join(dir, 'astro.config.mjs'), config);
  await rm(join(dir, 'src'), { recursive: true });
  const page = VALID_PAGE.replace('"home"', '"about"');
  await Bun.write(join(dir, 'content', 'default', 'pages', 'about.en.vxjson'), page);
  await Bun.write(join(dir, 'node_modules', 'a', 'a.css'), '');
  const files = { 'content.config.ts': WIRED_CONTENT_CONFIG, 'pages/about.astro': '', 'styles/site.css': '' };
  await Promise.all(Object.entries(files).map(([file, text]) => Bun.write(join(dir, folder, file), text)));
  return dir;
}

async function runDoctor(dir: string): Promise<{ exitCode: number; stdout: string }> {
  const result = await $`${CLI} doctor ${dir}`.quiet().nothrow();
  return { exitCode: result.exitCode, stdout: result.stdout.toString() };
}

describe('conloca doctor astro checks', () => {
  test('every astro check is skipped on a content-only project', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'conloca-astro-none-'));
    try {
      await Bun.write(join(dir, 'content', 'sites.json'), VALID_SITES);
      await Bun.write(join(dir, 'content', 'default', 'pages', 'home.en.vxjson'), VALID_PAGE);
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('(skipped: no astro.config found)');
      for (const id of ['C1', 'C2', 'C5', 'C6', 'C7', 'C8', 'C9', 'C10', 'C11', 'C13', 'C14', 'C15']) {
        expect(stdout).toContain(id);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('a fully wired astro project passes every astro check', async () => {
    const dir = await makeAstroProject('conloca-astro-ok-');
    try {
      const { exitCode, stdout } = await runDoctor(dir);
      expect(stdout).toContain('No problems');
      expect(exitCode).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C1: a missing content config is an error carrying the fix snippet', async () => {
    const dir = await makeAstroProject('conloca-astro-c1-missing-');
    try {
      await rm(join(dir, 'src', 'content.config.ts'));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('content.config');
      expect(stdout).toContain('conlocaPages');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C1: a content config that never registers Conloca collections is an error', async () => {
    const dir = await makeAstroProject('conloca-astro-c1-unwired-');
    try {
      await Bun.write(join(dir, 'src', 'content.config.ts'), 'export const collections = {};\n');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('@conloca/astro-cms/node/content');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  describe('on a site with its own srcDir', () => {
    test.each([
      ["'./app'", 'app/'],
      ["'.'", ''],
    ])('checks the files in srcDir %s', async (srcDir, folder) => {
      const dir = await makeSourceProject(srcDir, folder);
      try {
        const { stdout } = await runDoctor(dir);
        expect(stdout).toContain('✓ C1 ');
        expect(stdout).toContain(`error: ${folder}pages/about.astro does not set prerender`);
        expect(stdout).toContain(`warn: ${folder}pages/about.astro hides the Conloca page /about`);
        expect(stdout).toContain(`add siteStyles: './${folder}styles/site.css'`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test('C1: a content config left in src is an error naming the file Astro reads', async () => {
      const dir = await makeSourceProject("'./app'", 'app/');
      try {
        await rm(join(dir, 'app', 'content.config.ts'));
        await Bun.write(join(dir, 'src', 'content.config.ts'), WIRED_CONTENT_CONFIG);
        const { exitCode, stdout } = await runDoctor(dir);
        expect(exitCode).toBe(1);
        expect(stdout).toContain('create app/content.config.ts:');
        expect(stdout).toContain('// app/content.config.ts');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    test('C1: a srcDir doctor cannot read is a warning, and the checks that need it are skipped', async () => {
      const dir = await makeSourceProject('folder', 'app/');
      try {
        const { exitCode, stdout } = await runDoctor(dir);
        expect(exitCode).toBe(0);
        const reason = "astro.config does not show the site's srcDir as a plain string";
        expect(stdout).toContain(`warn: ${reason}, so doctor could not find the content config`);
        for (const id of ['C10', 'C11', 'C13', 'C15']) {
          expect(stdout).toMatch(new RegExp(`- ${id} .*skipped: ${reason}`));
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  test('C2: a siteName with no sites.json entry is an error naming both', async () => {
    const dir = await makeAstroProject('conloca-astro-c2-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace("siteName: 'default'", "siteName: 'blog'"),
      );
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('blog');
      expect(stdout).toContain('sites.json');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C2: a computed siteName is a warning, never a silent pass', async () => {
    const dir = await makeAstroProject('conloca-astro-c2-dyn-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace("siteName: 'default'", 'siteName: process.env.SITE_NAME'),
      );
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('could not determine');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C5: importing conlocaCMS from the package root is an error naming the fix', async () => {
    const dir = await makeAstroProject('conloca-astro-c5-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace("from '@conloca/astro-cms/node';", "from '@conloca/astro-cms';"),
      );
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain("'@conloca/astro-cms/node'");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C6: a missing puckConfigPath option is an error naming it', async () => {
    const dir = await makeAstroProject('conloca-astro-c6-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace("puckConfigPath: './src/puck.config.tsx',", ''),
      );
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('puckConfigPath');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('options passed as a variable degrade to could-not-determine warnings', async () => {
    const dir = await makeAstroProject('conloca-astro-dynopts-');
    try {
      const config = `import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';
import { cmsOptions } from './options.mjs';

export default defineConfig({
  integrations: [react(), conlocaCMS(cmsOptions)],
});
`;
      await Bun.write(join(dir, 'astro.config.mjs'), config);
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('could not determine');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C7: react() after conlocaCMS() is an error about the order', async () => {
    const dir = await makeAstroProject('conloca-astro-c7-order-');
    try {
      const config = GOOD_ASTRO_CONFIG.replace('react(),\n    conlocaCMS({', 'conlocaCMS({').replace(
        '    }),\n  ],',
        '    }),\n    react(),\n  ],',
      );
      await Bun.write(join(dir, 'astro.config.mjs'), config);
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('before conlocaCMS');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C7: a missing react() integration is an error', async () => {
    const dir = await makeAstroProject('conloca-astro-c7-noreact-');
    try {
      await Bun.write(join(dir, 'astro.config.mjs'), GOOD_ASTRO_CONFIG.replace('react(),\n    ', ''));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('react()');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C7: @astrojs/react missing from package.json is an error', async () => {
    const dir = await makeAstroProject('conloca-astro-c7-nodep-');
    try {
      const pkg = JSON.parse(GOOD_PACKAGE_JSON);
      delete pkg.dependencies['@astrojs/react'];
      await Bun.write(join(dir, 'package.json'), JSON.stringify(pkg));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('@astrojs/react');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C8: a missing peer dependency is an error naming it', async () => {
    const dir = await makeAstroProject('conloca-astro-c8-');
    try {
      const pkg = JSON.parse(GOOD_PACKAGE_JSON);
      delete pkg.devDependencies['@vitejs/plugin-react'];
      await Bun.write(join(dir, 'package.json'), JSON.stringify(pkg));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('@vitejs/plugin-react');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C9: jsx preserve is advisory — a warning naming react-jsx, exit 0', async () => {
    const dir = await makeAstroProject('conloca-astro-c9-');
    try {
      await Bun.write(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { jsx: 'preserve' } }));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('warn');
      expect(stdout).toContain('react-jsx');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C9: a missing jsx field warns instead of failing — working sites inherit preserve', async () => {
    const dir = await makeAstroProject('conloca-astro-c9-nojsx-');
    try {
      await Bun.write(join(dir, 'tsconfig.json'), JSON.stringify({ extends: 'astro/tsconfigs/strict' }));
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('warn');
      expect(stdout).toContain('react-jsx');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C9: an unparseable tsconfig is a warning, never a silent pass', async () => {
    const dir = await makeAstroProject('conloca-astro-c9-broken-');
    try {
      await Bun.write(join(dir, 'tsconfig.json'), '{ this is not json');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('could not');
      expect(stdout).toContain('tsconfig');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C10: output server flags pages without prerender by name', async () => {
    const dir = await makeAstroProject('conloca-astro-c10-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace('integrations: [', "output: 'server',\n  integrations: ["),
      );
      await Bun.write(join(dir, 'src', 'pages', 'about.astro'), '<h1>About</h1>\n');
      await Bun.write(join(dir, 'src', 'pages', 'ok.astro'), '---\nexport const prerender = true;\n---\n<h1>Ok</h1>\n');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(1);
      expect(stdout).toContain('about.astro');
      expect(stdout).not.toContain('ok.astro');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C10: an unreadable output value is a warning, never a silent pass', async () => {
    const dir = await makeAstroProject('conloca-astro-c10-dyn-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace('integrations: [', 'output: process.env.OUTPUT_MODE,\n  integrations: ['),
      );
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('could not');
      expect(stdout).toContain('output');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C11: a Conloca page served by a src/pages file is a warning naming both', async () => {
    const dir = await makeAstroProject('conloca-astro-c11-');
    try {
      await Bun.write(
        join(dir, 'content', 'default', 'pages', 'pricing.en.vxjson'),
        VALID_PAGE.replace('"id":"home"', '"id":"pricing"'),
      );
      await Bun.write(join(dir, 'src', 'pages', 'pricing.astro'), '<h1>Pricing</h1>\n');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('! C11');
      expect(stdout).toContain('src/pages/pricing.astro hides the Conloca page /pricing');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("C11: only the configured site's page is reported when another site has the same path", async () => {
    const dir = await makeAstroProject('conloca-astro-c11-sites-');
    try {
      await Bun.write(
        join(dir, 'content', 'sites.json'),
        JSON.stringify({
          sites: {
            default: { locales: ['en'], defaultLocale: 'en' },
            other: { locales: ['en'], defaultLocale: 'en' },
          },
          globalLocales: ['en'],
        }),
      );
      await Bun.write(
        join(dir, 'content', 'default', 'pages', 'about.en.vxjson'),
        VALID_PAGE.replace('"id":"home"', '"id":"about"'),
      );
      await Bun.write(
        join(dir, 'content', 'other', 'pages', 'about.en.vxjson'),
        VALID_PAGE.replace('"id":"home"', '"id":"other-about"'),
      );
      await Bun.write(join(dir, 'src', 'pages', 'about.astro'), '<h1>About</h1>\n');
      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(0);
      const report = JSON.parse(result.stdout.toString());
      const c11 = report.problems.filter((problem: { check: string }) => problem.check === 'C11');
      expect(c11).toHaveLength(1);
      expect(c11[0].message).toContain('src/pages/about.astro hides the Conloca page /about (about)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C11: index.astro passes when no Conloca page has its path', async () => {
    const dir = await makeAstroProject('conloca-astro-c11-index-');
    try {
      await Bun.write(join(dir, 'src', 'pages', 'index.astro'), '<h1>Home</h1>\n');
      const { stdout } = await runDoctor(dir);
      expect(stdout).toContain('✓ C11');
      expect(stdout).not.toContain('delete src/pages/index.astro');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C13: Astro pages and no Conloca pages is a warning pointing to the skill section', async () => {
    const dir = await makeAstroProject('conloca-astro-c13-');
    try {
      await rm(join(dir, 'content', 'default', 'pages', 'home.en.vxjson'));
      await Bun.write(join(dir, 'src', 'pages', 'index.astro'), '<h1>Home</h1>\n');
      await Bun.write(join(dir, 'src', 'pages', 'pricing.astro'), '<h1>Pricing</h1>\n');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('! C13');
      expect(stdout).toContain('src/pages has 2 static pages (/, /pricing)');
      expect(stdout).toContain('Converting an existing Astro page');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C14: an unknown component and field warn and never fail doctor', async () => {
    const dir = await makeC14Project('conloca-astro-c14-');
    try {
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('! C14');
      expect(stdout).toContain('default/pages/home.en.vxjson: component "Missing" is not in the Puck config');
      expect(stdout).toContain('Hero has no field "subtitel" (fields: title, image)');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C14: an unreadable Puck config is a single warning', async () => {
    const dir = await makeC14Project('conloca-astro-c14-unreadable-');
    try {
      await rm(join(dir, 'src', 'puck.config.ts'));
      const home = await Bun.file(join(dir, 'content', 'default', 'pages', 'home.en.vxjson')).text();
      await Bun.write(
        join(dir, 'content', 'default', 'pages', 'about.en.vxjson'),
        home.replace('"id":"home"', '"id":"about"'),
      );
      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(0);
      const report = JSON.parse(result.stdout.toString());
      const c14 = report.problems.filter((problem: { check: string }) => problem.check === 'C14');
      expect(c14).toHaveLength(1);
      expect(c14[0].message).toContain('could not read the Puck config');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C15: a stylesheet left out of siteStyles is a warning', async () => {
    const dir = await makeAstroProject('conloca-astro-c15-');
    try {
      await Bun.write(join(dir, 'src', 'styles', 'global.css'), 'body { margin: 0; }\n');
      const { exitCode, stdout } = await runDoctor(dir);
      expect(exitCode).toBe(0);
      expect(stdout).toContain('! C15');
      expect(stdout).toContain("siteStyles: './src/styles/global.css'");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C15: siteStyles on conlocaCMS passes', async () => {
    const dir = await makeAstroProject('conloca-astro-c15-set-');
    try {
      await Bun.write(join(dir, 'src', 'styles', 'global.css'), 'body { margin: 0; }\n');
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace(
          "contentRoot: './content',",
          "contentRoot: './content',\n      siteStyles: './src/styles/global.css',",
        ),
      );
      const { stdout } = await runDoctor(dir);
      expect(stdout).toContain('✓ C15');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('C15: an unreadable src/ skips the check with the reason, never a silent pass', async () => {
    const dir = await makeAstroProject('conloca-astro-c15-unreadable-');
    try {
      await rm(join(dir, 'src'), { recursive: true });
      await Bun.write(join(dir, 'src'), 'not a folder\n');
      const { stdout } = await runDoctor(dir);
      expect(stdout).toContain('(skipped: src/ could not be read (ENOTDIR))');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('--json carries the astro check ids in problems', async () => {
    const dir = await makeAstroProject('conloca-astro-json-');
    try {
      await Bun.write(
        join(dir, 'astro.config.mjs'),
        GOOD_ASTRO_CONFIG.replace("from '@conloca/astro-cms/node';", "from '@conloca/astro-cms';"),
      );
      const pkg = JSON.parse(GOOD_PACKAGE_JSON);
      delete pkg.devDependencies['@vitejs/plugin-react'];
      await Bun.write(join(dir, 'package.json'), JSON.stringify(pkg));

      const result = await $`${CLI} doctor --json ${dir}`.quiet().nothrow();
      expect(result.exitCode).toBe(1);
      const report = JSON.parse(result.stdout.toString());
      expect(report.ok).toBe(false);
      const ids = report.problems.map((problem: { check: string }) => problem.check);
      expect(ids).toContain('C5');
      expect(ids).toContain('C8');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
