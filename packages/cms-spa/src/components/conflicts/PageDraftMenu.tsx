import { Button, DotsHorizontalIcon, IconButton, MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@conloca/ui';
import cn from 'clsx';
import { useState } from 'react';
import type { PageRef } from '../../draft-tools.js';
import { getUIConfig } from '../../ui-config.js';
import { HEADER_FOLDED_ONLY, HEADER_WIDE_ONLY } from '../editor/EditorHeader.js';
import { RecentVersionsDialog } from './RecentVersionsDialog.js';

/**
 * One page's draft actions: discard its changes (the host confirms other people's work and offers Undo), or open its
 * recent versions, where a discarded draft can be restored. `label` names the page there. Renders only with the
 * host's draft tools. `inHeader` (in an EditorHeader): where the header folds its actions into More actions, the two
 * actions show there as buttons, so the header has one ⋯.
 */
export function PageDraftMenu({ page, label, inHeader = false }: { page: PageRef; label: string; inHeader?: boolean }) {
  const tools = getUIConfig().draftTools;
  const [versionsOpen, setVersionsOpen] = useState(false);
  if (!tools) return null;
  return (
    <>
      <span className={cn('inline-flex', inHeader && HEADER_WIDE_ONLY)}>
        <MenuRoot>
          <MenuTrigger
            render={<IconButton icon={DotsHorizontalIcon} label="Page draft" size="sm" tooltipAlign="end" />}
          />
          <MenuContent align="end">
            <MenuItem onClick={() => void tools.discardPage(page)}>Discard changes</MenuItem>
            <MenuItem onClick={() => setVersionsOpen(true)}>Recent versions</MenuItem>
          </MenuContent>
        </MenuRoot>
      </span>
      {inHeader && (
        <span className={cn('inline-flex gap-2', HEADER_FOLDED_ONLY)}>
          <Button variant="secondary" onClick={() => void tools.discardPage(page)}>
            Discard changes
          </Button>
          <Button variant="secondary" onClick={() => setVersionsOpen(true)}>
            Recent versions
          </Button>
        </span>
      )}
      <RecentVersionsDialog page={page} label={label} open={versionsOpen} onOpenChange={setVersionsOpen} />
    </>
  );
}
