import { useSitePages } from '@conloca/content-api-client';
import { buttonClasses, Plus01Icon, Upload01Icon } from '@conloca/ui';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RecentActivity } from './dashboard/RecentActivity.js';
import { CreatePageFlow } from './dialogs/CreatePageFlow.js';
import { NoPagesYet } from './pages/NoPagesYet.js';
import { Button } from './ui/index.js';

const DASHBOARD_SITE = 'default';

export function CMSDashboard() {
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const { data: sitePages } = useSitePages(DASHBOARD_SITE);
  // Only a load that succeeded empty means no pages; a failed load keeps Recent activity.
  const noPages = sitePages !== undefined && (sitePages.items?.length ?? 0) === 0;

  return (
    <div className="p-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl leading-8 font-semibold text-foreground" data-testid="dashboard-title">
          Dashboard
        </h1>
        <div className="flex items-center gap-2">
          <Link to="/media" className={buttonClasses({ variant: 'secondary' })}>
            <Upload01Icon />
            Upload
          </Link>
          {/* The empty state offers its own New page; one button per action. */}
          {!noPages && (
            <Button size="md" onClick={() => setShowCreateDialog(true)}>
              <Plus01Icon />
              New page
            </Button>
          )}
        </div>
      </div>

      {noPages ? (
        <NoPagesYet onCreatePage={() => setShowCreateDialog(true)} />
      ) : (
        <section>
          <h2 className="mb-2 px-3 font-mono text-xs leading-4 text-muted uppercase">Recent activity</h2>
          <RecentActivity />
        </section>
      )}

      <CreatePageFlow open={showCreateDialog} onOpenChange={setShowCreateDialog} site={DASHBOARD_SITE} />
    </div>
  );
}
