import { useState } from 'react';
import { conversionPrompt } from '../../convert-pages.js';
import type { PageConversionOffer } from '../../hooks/index.js';
import * as Dialog from '../dialog.js';
import { Button, Checkbox, CopyField } from '../ui/index.js';

interface MakePagesEditableDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  offer: PageConversionOffer;
}

/** Lets the person editing choose Astro pages to convert and copy the prompt that has a coding agent convert them. */
export function MakePagesEditableDialog({ open, onOpenChange, offer }: MakePagesEditableDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Content size="md">
        <Dialog.Header title="Make existing pages editable" />
        {/* Dialog.Content mounts the picker on every open, so each open starts with nothing chosen. */}
        <RoutePicker offer={offer} />
      </Dialog.Content>
    </Dialog.Root>
  );
}

function RoutePicker({ offer }: { offer: PageConversionOffer }) {
  const { facts, collection, candidates } = offer;
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const chosen = candidates?.filter((route) => checked.has(route)) ?? [];
  const prompt = conversionPrompt({ facts, collection, routes: chosen.length > 0 ? chosen : undefined });

  const toggle = (route: string) => {
    const next = new Set(checked);
    if (!next.delete(route)) next.add(route);
    setChecked(next);
  };

  return (
    <>
      <Dialog.Body className="space-y-4 text-sm leading-5">
        {candidates === undefined ? (
          <p className="text-muted">
            Conloca doesn't have this site's page list yet. The prompt asks your coding agent to update Conloca first,
            then list the pages so you can choose.
          </p>
        ) : (
          <>
            <p className="text-muted">Choose the pages to convert. Pages you don't choose stay as they are.</p>
            <ul className="space-y-2">
              {candidates.map((route) => (
                <li key={route}>
                  <Checkbox
                    checked={checked.has(route)}
                    onChange={() => toggle(route)}
                    label={<span className="font-medium">{route}</span>}
                  />
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="text-muted">
          Copy the prompt, then paste it into your coding agent or send it to your developer. Review the changes, then
          commit, push and deploy; converted pages then show up here.
        </p>
        {(candidates === undefined || chosen.length > 0) && (
          <CopyField value={prompt} label="Prompt" copyLabel="Copy prompt" />
        )}
      </Dialog.Body>
      <Dialog.Footer>
        <Dialog.Close render={<Button variant="secondary">Close</Button>} />
      </Dialog.Footer>
    </>
  );
}
