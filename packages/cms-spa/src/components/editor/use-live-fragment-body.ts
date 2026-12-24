import type { LocalizedEntry } from '@conloca/content-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { FrameLiveDoc } from '../../live/doc-channel.js';

/**
 * Hands a fragment's live text to the cached entry the page canvas reads once its editor leaves the doc. Live edits go
 * into the shared doc alone, so the page opened next would show the text from before them until a reload.
 */
export function useLiveFragmentBody(id: string, locale: string, live: FrameLiveDoc | undefined): void {
  const queryClient = useQueryClient();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `live` changes only once a switched locale's doc is open, so its own locale is the one rendered with it.
  useEffect(() => {
    if (!live) return undefined;
    const queryKey = ['content', id, locale];
    return () => {
      // A read still on its way may predate the last edits: it must not land over them.
      void queryClient.cancelQueries({ queryKey, exact: true });
      if (live.held) {
        // The parent refused some of this text, so only the server knows what is stored.
        void queryClient.invalidateQueries({ queryKey, exact: true });
        return;
      }
      const mdx = live.doc.getText('body').toJSON();
      queryClient.setQueryData<LocalizedEntry | null>(
        queryKey,
        (entry) =>
          entry && {
            ...entry,
            localized: { ...entry.localized, content: { ...entry.localized.content, mdx } },
          },
      );
    };
  }, [live]);
}
