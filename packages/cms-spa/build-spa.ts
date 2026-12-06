import { dirname, join } from 'node:path';
import { $, build } from 'bun';
import { processTailwindCSS, TAILWIND_CONFIG } from './tailwind-config.js';

const isDev = process.env.NODE_ENV !== 'production';
console.log(`Building CMS SPA (${isDev ? 'dev' : 'production'})...`);

// Step 1: Clean only SPA assets; tsc-js owns dist/ts (JavaScript and declarations).
await $`rm -rf ./dist/spa`;
await $`mkdir -p ./dist/spa`;

// Step 2: Process CSS with Tailwind
console.log('Processing CSS with Tailwind...');
await processTailwindCSS({
  output: TAILWIND_CONFIG.outputCompiled,
  minify: !isDev,
});

// Ship @conloca/ui's font files in dist/spa/files, beside every stylesheet written there, and point the CSS at
// them. Never loaded remotely, so the editor works offline wherever it is served. Tailwind keeps fonts.css's URLs as written.
const uiFiles = join(dirname(Bun.resolveSync('@conloca/ui/package.json', import.meta.dir)), 'dist/files');
await $`cp -R ${uiFiles} ./dist/spa/files`;
const compiledCss = await Bun.file(TAILWIND_CONFIG.outputCompiled).text();
await Bun.write(
  TAILWIND_CONFIG.outputCompiled,
  compiledCss.replace(/url\(\s*(['"]?)[^'")]*?([^/'")]+\.woff2)\1\s*\)/g, 'url(./files/$2)'),
);

// Dev mode: CSS only - Vite loads source directly via virtual module
if (isDev) {
  // Copy CSS to dist/spa for serving (astro-cms serves the directory under its own base path; an app that embeds the
  // editor imports it through Vite).
  await $`cp ${TAILWIND_CONFIG.outputCompiled} ./dist/spa/main.css`;
  await $`rm -f ${TAILWIND_CONFIG.outputCompiled}`;
  console.log('Dev build complete (CSS assets)');
  process.exit(0);
}

// Production: Bundle with Bun
console.log('Bundling with Bun...');
const bundleResult = await build({
  entrypoints: ['./src/main.html'],
  outdir: './dist/spa',
  minify: true,
  sourcemap: 'none',
  naming: {
    entry: '[name].[hash].[ext]',
    chunk: '[name].[hash].[ext]',
    asset: '[name].[hash].[ext]',
  },
  publicPath: '/__cms/',
  // Font URLs stay as written: the files are copied above. Bundled, they would be inlined as data URIs, and each
  // unicode-range subset would no longer load only when a page needs it.
  // Externalize dependencies that the consumer must provide
  // Note: Bun requires explicit strings, not regex patterns
  external: [
    '*.woff2',
    // React ecosystem
    'tailwindcss',
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'react-dom',
    'react-dom/client',
    // Workspace packages (prevent circular dependency during build)
    '@conloca/mdx',
    '@conloca/content-api',
    '@conloca/content-api-client',
  ],
});

// Step 4: Clean up temporary files
await $`rm -f ${TAILWIND_CONFIG.outputCompiled}`;

if (!bundleResult.success) {
  console.error('Build failed:', bundleResult.logs);
  process.exit(1);
}

// Step 5: Ensure there's an index.html in the output
const htmlFiles = bundleResult.outputs.filter((o) => o.path.endsWith('.html'));
if (htmlFiles.length > 0 && !htmlFiles.some((f) => f.path.endsWith('index.html'))) {
  // Copy the main.html to index.html for compatibility
  const mainHtml = htmlFiles[0];
  await $`cp ${mainHtml.path} ./dist/spa/index.html`;
}

console.log('Build complete!');
