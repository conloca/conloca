import type { LocalizedEntry } from '@conloca/content-api-client';
import { AlertTriangleIcon, Button, LinkExternalIcon } from '@conloca/ui';
import { useNavigate, useParams } from 'react-router-dom';

interface MDXEditFieldProps {
  entry: LocalizedEntry;
}

/**
 * Custom field component for editing MDX fragment content from inside the Puck
 * page editor's right-hand properties panel.
 *
 * Opens the displayed translation on the dedicated fragment route rather
 * than opening a modal. The page-route editor brings unsaved-changes guarding,
 * conflict recovery, locale switching, and Cmd+S — none of which the modal
 * had. The `?from=page` flag asks FragmentEditor to surface a shared-content
 * warning banner and offer a back arrow that returns to this page.
 */
export function MDXEditField({ entry }: MDXEditFieldProps) {
  const navigate = useNavigate();
  // `:id` exists because MDXEditField is only rendered inside the Puck page
  // editor, which mounts at `/pages/:id`. If we ever surface this field
  // elsewhere the navigation will silently lose the return path, so the
  // button still works (lands on /fragments/:id with Back returning to the fragments list).
  const { id: pageId } = useParams<{ id: string }>();

  const handleOpenEditor = () => {
    const target = `/fragments/${entry.id}`;
    const query = pageId ? new URLSearchParams({ from: 'page', pageId, locale: entry.localized.locale }) : null;
    void navigate(query ? `${target}?${query}` : target);
  };

  return (
    <div className="space-y-2">
      {/* Shared content warning */}
      <div className="flex items-start gap-2 rounded-md border border-yellow-08 dark:border-yellow-03 bg-yellow-11 dark:bg-yellow-02 px-3 py-2 text-xs text-yellow-02 dark:text-yellow-09">
        <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>This is a shared fragment. Editing it will update every page that uses it.</span>
      </div>

      <Button
        variant="secondary"
        onClick={handleOpenEditor}
        className="w-full"
        title="Open this fragment in the dedicated editor"
        data-testid="mdx-edit-field-open"
      >
        <LinkExternalIcon />
        Open fragment editor
      </Button>
    </div>
  );
}
