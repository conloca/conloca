import { Button, DotsHorizontalIcon, IconButton, MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@conloca/ui';
import cn from 'clsx';
import { type ReactNode, useState } from 'react';
import type { PageRef } from '../../draft-tools.js';
import { getUIConfig } from '../../ui-config.js';
import { HEADER_FOLDED_ONLY, HEADER_WIDE_ONLY } from '../editor/EditorHeader.js';
import { RecentVersionsDialog } from './RecentVersionsDialog.js';

/**
 * One page's draft actions, as menu items for a menu of the caller's, and the dialog Recent versions opens, to render
 * beside that menu: discard its changes (the host confirms other people's work and offers Undo), or open its recent
 * versions, where a discarded draft can be restored. `label` names the page there; `onDiscarded` runs once a discard
 * went through. `discard` and `openVersions` run the two actions from controls of the caller's own. Null without the
 * host's draft tools or a page.
 */
export function usePageDraftActions(
  page: PageRef | null,
  label: string,
  onDiscarded?: () => void,
): { items: ReactNode; dialog: ReactNode; discard: () => void; openVersions: () => void } | null {
  const tools = getUIConfig().draftTools;
  const [versionsOpen, setVersionsOpen] = useState(false);
  if (!tools || !page) return null;
  const discard = () =>
    void tools.discardPage(page).then((outcome) => {
      if (outcome.ok) onDiscarded?.();
    });
  const openVersions = () => setVersionsOpen(true);
  return {
    items: (
      <>
        <MenuItem onClick={discard}>Discard changes</MenuItem>
        <MenuItem onClick={openVersions}>Recent versions</MenuItem>
      </>
    ),
    dialog: <RecentVersionsDialog page={page} label={label} open={versionsOpen} onOpenChange={setVersionsOpen} />,
    discard,
    openVersions,
  };
}

/**
 * One page's draft actions ({@link usePageDraftActions}) in a menu of their own, named `menuLabel`. Renders only with
 * the host's draft tools. `inHeader` (in an EditorHeader): where the header folds its actions into More actions, the
 * two actions show there as buttons, so the header has one ⋯.
 */
export function PageDraftMenu({
  page,
  label,
  onDiscarded,
  menuLabel = 'Page draft',
  inHeader = false,
}: {
  page: PageRef;
  label: string;
  onDiscarded?: () => void;
  menuLabel?: string;
  inHeader?: boolean;
}) {
  const actions = usePageDraftActions(page, label, onDiscarded);
  if (!actions) return null;
  return (
    <>
      <span className={cn('inline-flex', inHeader && HEADER_WIDE_ONLY)}>
        <MenuRoot>
          <MenuTrigger
            render={<IconButton icon={DotsHorizontalIcon} label={menuLabel} size="sm" tooltipAlign="end" />}
          />
          <MenuContent align="end">{actions.items}</MenuContent>
        </MenuRoot>
      </span>
      {inHeader && (
        <span className={cn('inline-flex gap-2', HEADER_FOLDED_ONLY)}>
          <Button variant="secondary" onClick={actions.discard}>
            Discard changes
          </Button>
          <Button variant="secondary" onClick={actions.openVersions}>
            Recent versions
          </Button>
        </span>
      )}
      {actions.dialog}
    </>
  );
}
