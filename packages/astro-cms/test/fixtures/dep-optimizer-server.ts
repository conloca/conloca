/**
 * A dev server for the folder named on the command line, with the dependency bundling options the integration gives a
 * site. A process of its own: the test setup's simulated browser replaces timers Vite relies on. Sends its address to
 * the test that started it.
 */
import { pathToFileURL } from 'node:url';
import { createServer, type UserConfig } from 'vite';
import { conlocaCMS } from '../../src/plugin-spa.js';

const cwd = `${process.cwd()}/`;
const noop = () => {};
let rolldownOptions: NonNullable<UserConfig['optimizeDeps']>['rolldownOptions'];
// SAFETY: the setup hook reads only the config fields, callbacks, command and logger stubbed here.
// oxlint-disable typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
await conlocaCMS({ contentRoot: './test', puckConfigPath: './src/puck.config.tsx' }).hooks['astro:config:setup']?.({
  config: {
    output: 'server',
    publicDir: pathToFileURL(`${cwd}public/`),
    base: '/',
    root: pathToFileURL(cwd),
    srcDir: pathToFileURL(`${cwd}src/`),
  },
  updateConfig: ({ vite }: { vite?: UserConfig }) => {
    rolldownOptions = vite?.optimizeDeps?.rolldownOptions ?? rolldownOptions;
  },
  injectRoute: noop,
  command: 'dev',
  logger: { info: noop, warn: noop, error: noop, debug: noop },
} as never);
// oxlint-enable typescript/no-unsafe-type-assertion

const server = await createServer({
  root: process.argv[2],
  configFile: false,
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1', watch: null },
  optimizeDeps: { include: ['editor'], rolldownOptions },
});
await server.listen();
process.send?.(server.resolvedUrls?.local[0]);
