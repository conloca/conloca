import { Button, Tooltip } from '@conloca/ui';
import { getUIConfig } from '../../ui-config.js';
import { toast } from '../toast.js';
import { DOCS_PREVIEW_UNAVAILABLE } from './preview-availability.js';

/**
 * The Preview control of a docs page in the workspace editor. Docs pages are prerendered, so a preview link would show
 * the published page: the control stays, focusable and explained, rather than opening something that looks wrong.
 */
export function DocsPreviewButton() {
  if (getUIConfig().openPreview === undefined) return null;
  return (
    <Tooltip content={DOCS_PREVIEW_UNAVAILABLE} side="bottom">
      {/* `aria-disabled`, not `disabled`: a disabled button swallows the click whose toast says why. */}
      <Button
        variant="secondary"
        aria-disabled="true"
        aria-label={`Preview unavailable. ${DOCS_PREVIEW_UNAVAILABLE}`}
        onClick={() => toast.info(DOCS_PREVIEW_UNAVAILABLE)}
        data-testid="mdx-page-preview"
      >
        Preview
      </Button>
    </Tooltip>
  );
}
