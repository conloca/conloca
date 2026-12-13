import { useEffect, useState } from 'react';

export function once<T>(load: () => Promise<T>) {
  let promise: Promise<T> | undefined;
  return () => {
    if (!promise) {
      promise = load();
      // An abandoned render never mounts the effect that would observe this rejection.
      void promise.catch(() => {});
    }
    return promise;
  };
}

export const editorModules = {
  mdxEditor: once(() => import('./mdx-editor-bundle.js')),
  pageEditor: once(() => import('./PageEditor.js')),
  mediaPage: once(() => import('../pages/MediaPage.js')),
};

/** Don't suspend the screen: its data queries must mount even while the module is in flight. */
export function useEditorModule<T>(promise: Promise<T>) {
  const [module, setModule] = useState<T>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    let mounted = true;
    void promise.then(
      (value) => {
        if (mounted) setModule(() => value);
      },
      (error) => {
        if (mounted) setFailure({ error });
      },
    );
    return () => {
      mounted = false;
    };
  }, [promise]);
  if (failure) throw failure.error;
  return module;
}
