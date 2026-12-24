import { type DevEnvironment, isRunnableDevEnvironment } from 'vite';

/** The module Astro serves the loaded content from. */
const DATA_STORE_ID = '\0astro:data-layer-content';

/**
 * Keeps a page that is rendering while the content changes from leaving the old content behind for later pages. Call the
 * returned function on every change, before the browser hears of it.
 *
 * Astro drops only its data store module on a change. The modules that hold what they read from it are left to Vite,
 * which tells the renderer once that each has changed; when Astro collects the styles of a page still rendering, it uses
 * that notice up, and the renderer keeps the old content until the next change. Vite also keeps, and shares with later
 * pages, a read of the data store that began before the change.
 */
export function keepContentFresh(environment: DevEnvironment): () => void {
  let changes = 0;
  const fetchModule = environment.fetchModule.bind(environment);
  environment.fetchModule = async (id, importer, options) => {
    for (;;) {
      const before = changes;
      // oxlint-disable-next-line eslint/no-await-in-loop -- a read the content changed under starts over.
      const module = await fetchModule(id, importer, options);
      if (changes === before || !id.includes('astro:data-layer-content')) return module;
    }
  };

  return () => {
    changes++;
    const dataStore = environment.moduleGraph.getModuleById(DATA_STORE_ID);
    if (dataStore) environment.moduleGraph.invalidateModule(dataStore);
    if (!isRunnableDevEnvironment(environment)) return;
    const { evaluatedModules } = environment.runner;
    // Grows while it is walked, up to every module that directly or indirectly imports the data store.
    const outdated = new Set([DATA_STORE_ID]);
    for (const id of outdated) {
      const module = evaluatedModules.getModuleById(id);
      if (!module) continue;
      evaluatedModules.invalidateModule(module);
      for (const importer of module.importers) outdated.add(importer);
    }
  };
}
