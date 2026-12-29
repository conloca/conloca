import { posix } from 'node:path';
import type { PackageManagerCommands } from '../lib/package-manager.js';

/** The astro.config.mjs a created project starts with: every generated file already wired. */
export function renderAstroConfig(siteName: string): string {
  // The command validates the site name, but escaping here means no name can ever emit broken JS.
  const literal = siteName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `// @ts-check
import node from '@astrojs/node';
import react from '@astrojs/react';
import { conlocaCMS } from '@conloca/astro-cms/node';
import { defineConfig } from 'astro/config';
import { schemaTypia } from './typia-vite.mjs';

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  integrations: [
    // react() must come before conlocaCMS(): the visual editor is a React app.
    react(),
    conlocaCMS({
      contentRoot: './content',
      puckConfigPath: './src/puck.config.tsx',
      schemasPath: './src/schemas/data.ts',
      assetsPath: './public/media',
      routing: {
        routes: {
          pages: {
            pattern: '/[...slug]',
            collection: 'pages',
            layout: './src/layouts/Layout.astro',
          },
        },
        fallback: '404',
        siteName: '${literal}',
        locale: 'en',
      },
    }),
  ],
  // Generates the validators and form metadata src/schemas/data.ts declares.
  vite: { plugins: [...schemaTypia()] },
});
`;
}

/** The native Typia transform for \`src/schemas/\`, the modules that author \`typia.*<T>()\` call sites. */
export const TYPIA_VITE_TEMPLATE = `import { fileURLToPath } from 'node:url';
import ttsc from '@ttsc/unplugin/vite';
import { TtscCompiler } from 'ttsc';

const project = fileURLToPath(new URL('./tsconfig.typia.json', import.meta.url));

/** Where the Typia call sites live; ttsc compiling any other module is work for nothing. */
const SCHEMAS = /[\\\\/]src[\\\\/]schemas[\\\\/]/;

/** The aliases Astro gives every site that ttsc cannot forward to its compile. */
const ASTRO_ALIASES = new Map([
  ['randombytes', 'randombytes/browser'],
  ['astro:middleware', 'astro/virtual-modules/middleware.js'],
  ['astro:schema', 'astro/zod'],
  ['astro:components', 'astro/components'],
]);

/** The plugin with its transform hook narrowed to the schema modules. */
function onlySchemas(plugin) {
  const transform = plugin.transform;
  if (!transform) return plugin;
  const hook = typeof transform === 'function' ? { handler: transform } : transform;
  return { ...plugin, transform: { ...hook, filter: { ...hook.filter, id: SCHEMAS } } };
}

/**
 * Compiles the Typia call sites in src/schemas/ into generated validators and
 * JSON Schema metadata. Astro's content config and the CMS editor both load
 * those modules through this Vite pipeline.
 *
 * @returns {import('vite').Plugin[]}
 */
export function schemaTypia() {
  // Builds ttsc's typia plugin now, before Vite runs: a first build on a cold cache takes minutes, and Astro's content
  // sync gives the module that needs it 60 s. Warm, this only checks the cache.
  new TtscCompiler({ tsconfig: project }).prepare();
  const plugins = ttsc({ project });
  return (Array.isArray(plugins) ? plugins : [plugins]).map((plugin) => {
    const { configResolved } = plugin;
    if (typeof configResolved !== 'function') return onlySchemas(plugin);
    return {
      ...onlySchemas(plugin),
      // ttsc adds an unfiltered transform to each dependency scan here, which made a dev server's first editor load
      // run ttsc over every TypeScript file the scan reaches, the whole CMS editor included.
      // shortcut: only Rolldown's scan (Vite 8, which Astro 7 runs) is narrowed; an esbuild scan (Vite 7) is not.
      configResolved(config) {
        // ttsc prints a line for each alias it cannot forward. Astro's own are not yours to fix, so ttsc never sees
        // them; it still names an alias you add.
        const alias = config.resolve.alias.filter((a) => ASTRO_ALIASES.get(a.find) !== a.replacement);
        configResolved.call(this, { ...config, resolve: { ...config.resolve, alias } });
        for (const { optimizeDeps } of [config, ...Object.values(config.environments ?? {})]) {
          const scan = optimizeDeps?.rolldownOptions;
          if (!Array.isArray(scan?.plugins)) continue;
          scan.plugins = scan.plugins.map((p) => (p?.name === 'ttsc-dependency-scan' ? onlySchemas(p) : p));
        }
      },
    };
  });
}
`;

/** The program typia-vite.mjs compiles: only the schema modules. */
export const TYPIA_TSCONFIG_TEMPLATE = `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": []
  },
  "include": ["src/schemas/**/*.ts"]
}
`;

/** typia-vite.mjs and its tsconfig for a site whose schemas live in `<folder>/schemas/`; '' is the project itself. */
export function typiaFiles(folder: string): [file: string, text: string][] {
  const schemas = posix.join(folder, 'schemas');
  const pattern = schemas.replace(/[^\w/]/g, '\\$&').replaceAll('/', '[\\\\/]');
  // In the project folder itself, `schemas` alone would also match those of installed packages.
  const start = folder === '' ? '^(?!.*[\\\\/]node_modules[\\\\/]).*' : '';
  return [
    [
      'typia-vite.mjs',
      TYPIA_VITE_TEMPLATE.replace('/[\\\\/]src[\\\\/]schemas', () => `/${start}[\\\\/]${pattern}`).replaceAll(
        'src/schemas/',
        () => `${schemas}/`,
      ),
    ],
    ['tsconfig.typia.json', TYPIA_TSCONFIG_TEMPLATE.replace('src/schemas/', () => `${schemas}/`)],
  ];
}

export const TSCONFIG_TEMPLATE = `{
  "extends": "astro/tsconfigs/strict",
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "react"
  },
  "include": [".astro/types.d.ts", "**/*"],
  "exclude": ["dist"]
}
`;

/** The starter data schemas a site's data collections are declared and validated by. */
export const DATA_SCHEMAS_TEMPLATE = `import { defineDataSchema } from '@conloca/astro-cms/page-schemas';
import typia, { type tags } from 'typia';

/**
 * Data collection schemas for the CMS.
 *
 * Each key is a collection name (matching folders in content/data/). Each value
 * is a TypeScript type plus what Typia generates for it at build time (wired by
 * typia-vite.mjs in astro.config.mjs): \`validate\` checks every stored entry
 * when the collection loads, and \`metadata\` is the JSON Schema the CMS renders
 * the entry form from.
 *
 * Tips:
 * - A JSDoc comment on a field becomes its help text in the form
 * - Optional properties (\`?\`) are optional fields
 * - Supported controls: string, number, boolean, date (\`string & tags.Format<'date-time'>\`),
 *   email / url (\`tags.Format\`), string literal unions (select), arrays
 * - \`single: true\` marks a collection that holds one entry (site settings, a header);
 *   a layout reads it with \`conlocaSingleDataEntry\` from '@conloca/astro-cms/collections'
 */

/** Authors collection - blog post authors, team members, etc. */
export interface Author {
  /** Full name */
  name: string;
  /** Short biography */
  bio: string;
  /** Profile image URL */
  avatar?: string & tags.Format<'url'>;
  /** Twitter handle (e.g., @username) */
  twitter?: string;
  /** Contact email */
  email?: string & tags.Format<'email'>;
}

/** Settings collection - site configuration, feature flags, etc. */
export interface Settings {
  /** Site name */
  siteName?: string;
  /** Contact email address */
  contactEmail?: string & tags.Format<'email'>;
}

export const dataSchemas = {
  authors: defineDataSchema<Author>({
    validate: typia.plain.createValidatePrune<Author>(),
    metadata: typia.json.schema<Author>(),
    titleField: 'name',
  }),
  settings: defineDataSchema<Settings>({
    validate: typia.plain.createValidatePrune<Settings>(),
    metadata: typia.json.schema<Settings>(),
    label: 'Site settings',
    single: true,
  }),
};
`;

/** Declares every content collection by name; without it every content page 404s. */
export const CONTENT_CONFIG_TEMPLATE = `import { conlocaData, conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';
import { dataSchemas } from './schemas/data';

export const collections = {
  pages: conlocaPages(),
  ...conlocaData({ dataSchemas }),
  ...conlocaFragments(),
};
`;

export const GITIGNORE_TEMPLATE = `# build output
dist/
# generated types
.astro/
# dependencies
node_modules/
# environment variables
.env
.env.production
# Conloca build output
.conloca/
# OS files
.DS_Store
`;

export function renderReadme(name: string, { run, exec }: PackageManagerCommands): string {
  return `# ${name}

An Astro site edited with [Conloca CMS](https://conloca.com).

- \`${run} dev\` — start the site, then open http://localhost:4321/__cms to edit pages.
- \`${run} build\` — production build.
- \`${run} doctor\` — check the Conloca setup; run it first whenever something looks wrong.
- \`${exec} conloca --help\` — list the commands that add pages, data entries and images. Run each of them with the
  same \`${exec} conloca\` in front.

The first start or build takes a few minutes, the next ones seconds. It fills a cache in \`node_modules/.cache\` that needs
about 3 GB of disk space. Deleting \`node_modules\` deletes it too, and the next start is a first one again.

CI installs from the lockfile, so commit it.

Pages live in \`content/\` as \`.vxjson\` files built from the components in \`src/components/puck/\`.
Working with a coding agent? \`.claude/skills/conloca/SKILL.md\` teaches it Conloca.
`;
}
