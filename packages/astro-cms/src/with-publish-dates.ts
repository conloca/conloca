import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContentAPI, isContentPublished, localesOf } from '@conloca/content-api/reader';
import type { Loader, LoaderContext } from 'astro/loaders';
import { defaultContentRoot } from './collections.js';

/**
 * Wraps another loader, such as Starlight's `docsLoader`, so the MDX pages its
 * publish dates hide now are left out of the collection. The dates come from the
 * content index, because a docs schema drops the date keys from `entry.data`.
 */
export function withPublishDates(loader: Loader, options: { contentRoot?: string } = {}): Loader {
  return {
    ...loader,
    async load(context: LoaderContext): Promise<void> {
      const root = fileURLToPath(context.config.root);
      // shortcut: the dates are read once per load, so a date edited while `astro dev` runs counts after a restart.
      const hidden = await hiddenMdxPages(options.contentRoot ?? defaultContentRoot());
      const isHidden = (entry: { filePath?: string }) =>
        entry.filePath !== undefined && hidden.has(resolve(root, entry.filePath));
      // The inner loader's file watcher keeps calling set on this store after load returns.
      const store: LoaderContext['store'] = {
        ...context.store,
        set: (entry) => {
          if (!isHidden(entry)) return context.store.set(entry);
          context.store.delete(entry.id);
          return false;
        },
      };
      await loader.load({ ...context, store });
      // An unchanged file keeps its entry from the last build without a set call.
      for (const [id, entry] of context.store.entries()) if (isHidden(entry)) context.store.delete(id);
    },
  };
}

/** The absolute file of every MDX page translation that `isContentPublished` refuses now. */
async function hiddenMdxPages(contentRoot: string): Promise<Set<string>> {
  const api = await createContentAPI({ contentRoot });
  const hidden = new Set<string>();
  for (const page of api.listAllContent({ kind: 'page' })) {
    if (page.type !== 'mdx') continue;
    for (const version of localesOf(page)) {
      if (version.sourcePath && !isContentPublished(version)) hidden.add(resolve(version.sourcePath));
    }
  }
  return hidden;
}
