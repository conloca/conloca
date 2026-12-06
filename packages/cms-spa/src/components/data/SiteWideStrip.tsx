import { Skeleton } from '@conloca/ui';
import { Link } from 'react-router-dom';

/** A single-entry collection (site settings, a footer) as the Site-wide strip shows it. */
export interface SiteWideItem {
  label: string;
  /** Whether its one entry exists; unknown while the list loads. */
  isSetUp?: boolean;
  /** Its element id, the jump bar's target. */
  id: string;
  /** Its page: the entry's form, or the empty Set up form when it is not set up yet. */
  to: string;
}

/** The collections that hold one entry each, used on every page of the site; `canSetUp` offers Set up for empty ones. */
export function SiteWideStrip({ items, canSetUp }: { items: SiteWideItem[]; canSetUp: boolean }) {
  return (
    <section aria-labelledby="data-site-wide" className="mt-8">
      <div className="flex items-baseline gap-2 border-b border-line pb-2">
        <h2 id="data-site-wide" className="text-base leading-6 font-semibold text-foreground">
          Site-wide
        </h2>
        <p className="text-sm leading-5 text-muted">· Used on every page</p>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-8 gap-y-2 text-sm leading-5">
        {items.map((item) => (
          <li key={item.id} id={item.id} tabIndex={-1} className="flex items-center gap-2">
            {item.isSetUp === undefined ? (
              <>
                <span className="font-medium text-foreground">{item.label}</span>
                <Skeleton className="w-20" />
              </>
            ) : item.isSetUp ? (
              <Link to={item.to} className="font-medium text-link">
                {item.label} <span aria-hidden>›</span>
              </Link>
            ) : (
              <>
                <span className="font-medium text-foreground">{item.label}</span>
                <span className="text-muted">Not set up yet{canSetUp && ' ·'}</span>
                {canSetUp && (
                  <Link to={item.to} aria-label={`Set up ${item.label}`} className="text-link">
                    Set up
                  </Link>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
