import { localesOf, type PageStatus, pageStatusOf, useSitePages } from '@conloca/content-api-client';
import { Alert01Icon, File01Icon, List, ListRow, Skeleton, SkeletonGroup, StatusDot } from '@conloca/ui';
import { useMemo } from 'react';
import { useHref, useLinkClickHandler } from 'react-router-dom';
import { getUIConfig, pageStatusLabel } from '../../ui-config.js';
import { relativeTime } from '../../utils/format-date.js';
import { isListOutage } from '../pages/page-list-model.js';

interface RecentPage {
  id: string;
  title: string;
  path: string;
  modified: Date;
  status: PageStatus;
}

export function RecentActivity() {
  const { data, isLoading, isPaused, error } = useSitePages(getUIConfig().contentSite ?? 'default');

  const recentPages = useMemo<RecentPage[]>(() => {
    if (!data?.items) return [];

    const pages: RecentPage[] = [];

    for (const entry of data.items) {
      const locales = Array.from(localesOf(entry));
      if (locales.length === 0) continue;

      const firstLocale = locales[0];
      let latestModified = new Date(firstLocale.modified);
      for (const loc of locales) {
        const d = new Date(loc.modified);
        if (d > latestModified) latestModified = d;
      }

      const status = pageStatusOf(entry);

      pages.push({
        id: entry.id,
        title: firstLocale.meta.title || entry.id,
        path: firstLocale.pathname || '/',
        modified: latestModified,
        status,
      });
    }

    return pages.sort((a, b) => b.modified.getTime() - a.modified.getTime()).slice(0, 10);
  }, [data]);

  if (isLoading) {
    return (
      // The loaded rows' anatomy: status dot, title line and meta line, divided as the list divides them.
      <SkeletonGroup label="Loading recent activity">
        <List>
          {[0, 1, 2, 3, 4].map((row) => (
            <ListRow
              key={row}
              leading={<Skeleton className="size-[6px] rounded-full" />}
              title={<Skeleton className="my-0.5 w-40 max-w-full" />}
              meta={<Skeleton className="my-0.5 h-3 w-56 max-w-full" />}
            />
          ))}
        </List>
      </SkeletonGroup>
    );
  }

  const failure = (error || isPaused) && (
    <div role="status" className="text-center py-8">
      <Alert01Icon className="h-8 w-8 text-red-04 dark:text-red-08 mx-auto mb-2" />
      <p className="text-sm text-muted">Failed to load recent activity</p>
    </div>
  );
  if (failure && ((error && !isListOutage(error)) || recentPages.length === 0)) return failure;

  if (recentPages.length === 0) {
    return (
      <div className="text-center py-8">
        <File01Icon className="h-8 w-8 text-grey-06 dark:text-grey-05 mx-auto mb-2" />
        <p className="text-sm text-muted">No pages yet</p>
      </div>
    );
  }

  return (
    <>
      {failure}
      <List aria-label="Recent activity">
        {recentPages.map((page) => (
          <RecentRow key={page.id} page={page} />
        ))}
      </List>
    </>
  );
}

const statusTone = { published: 'success', draft: 'neutral', scheduled: 'warning' } as const;

/** One page as a router link: `useLinkClickHandler` keeps the click in the app's router. */
function RecentRow({ page }: { page: RecentPage }) {
  const to = `/pages/${page.id}`;
  const href = useHref(to);
  const onClick = useLinkClickHandler<HTMLElement>(to);
  return (
    <ListRow
      data-testid="recent-activity-row"
      href={href}
      onClick={onClick}
      // The status reads in the meta line, whole: a column for it before the title would wrap a longer configured
      // label and take a phone row's room.
      leading={<StatusDot tone={statusTone[page.status]} className="block" />}
      title={page.title}
      meta={
        <>
          <span className="whitespace-nowrap">
            <span className="sr-only">Status: </span>
            {pageStatusLabel(page.status)}
          </span>
          {' · '}
          <span className="font-mono">{page.path}</span> · {relativeTime(page.modified)}
        </>
      }
    />
  );
}
