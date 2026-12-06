import { EmptyState, Plus01Icon } from '@conloca/ui';
import { useState } from 'react';
import { usePageConversion } from '../../hooks/index.js';
import { editorWriteAccess } from '../../write-access.js';
import { MakePagesEditableDialog } from '../dialogs/MakePagesEditableDialog.js';
import { Button } from '../ui/index.js';

/** The empty site: explains that Conloca edits pages stored as content and offers to convert or create one. */
export function NoPagesYet({ onCreatePage }: { onCreatePage: () => void }) {
  const offer = usePageConversion([]);
  const [converting, setConverting] = useState(false);
  const writable = editorWriteAccess().writable;

  return (
    <div className="py-12 px-4">
      <EmptyState
        title={<span data-testid="no-pages-message">No pages yet</span>}
        description={
          <>
            Conloca edits pages that are stored as content.
            {offer &&
              " Pages that are still Astro files can be made editable by whoever maintains the site's code: Conloca gives you a prompt for your developer or coding agent."}
          </>
        }
        actions={
          writable && (
            <>
              {/* The header hides its New page while this one shows, so the hook id moves here. */}
              <Button size="md" onClick={onCreatePage} data-testid="new-page-button">
                <Plus01Icon />
                New page
              </Button>
              {offer && (
                <Button size="md" variant="secondary" onClick={() => setConverting(true)}>
                  Make an existing page editable
                </Button>
              )}
            </>
          )
        }
      />
      {offer && <MakePagesEditableDialog open={converting} onOpenChange={setConverting} offer={offer} />}
    </div>
  );
}
