import { fileURLToPath } from 'node:url';
import ttsc from '@ttsc/unplugin/vite';

const project = fileURLToPath(new URL('./tsconfig.typia.json', import.meta.url));

/** Narrows a transform hook to the modules under `src/schemas/`. */
function onlySchemas(transform) {
  const hook = typeof transform === 'function' ? { handler: transform } : transform;
  return { ...hook, filter: { ...hook.filter, id: /[\\/]src[\\/]schemas[\\/]/ } };
}

/**
 * Native Typia transform for the modules under `src/schemas/`, which author
 * `typia.*<T>()` call sites. Both consumers of those modules go through this
 * Vite pipeline: Astro's content config (entry validation in the Conloca
 * loader) and the CMS editor bundle (`schemasPath`).
 *
 * @returns {import('vite').Plugin[]}
 */
export function schemaTypia() {
  const plugins = ttsc({ project });
  return (Array.isArray(plugins) ? plugins : [plugins]).map((plugin) => {
    const { transform, configResolved } = plugin;
    const scoped = transform ? { ...plugin, transform: onlySchemas(transform) } : plugin;
    if (typeof configResolved !== 'function') return scoped;
    return {
      ...scoped,
      // ttsc also gives Vite's dependency scan a transform of its own, run on every TypeScript file the scan reaches.
      // Each run blocks the dev server for about 100 ms even when the file is outside tsconfig.typia.json, so on a large
      // graph (the editor's source, here) no request is answered until the scan ends. Same scope as the transform above.
      configResolved(config) {
        const result = configResolved.call(this, config);
        const environments = Object.values(config.environments ?? {}).map((environment) => environment.optimizeDeps);
        for (const options of [config.optimizeDeps, ...environments]) {
          for (const scan of [options?.rolldownOptions?.plugins ?? []].flat(Number.POSITIVE_INFINITY)) {
            if (scan?.name === 'ttsc-dependency-scan' && scan.transform) scan.transform = onlySchemas(scan.transform);
          }
        }
        return result;
      },
    };
  });
}
