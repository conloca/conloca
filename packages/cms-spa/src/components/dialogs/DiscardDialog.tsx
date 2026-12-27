import { type ReactNode, type RefObject, useRef } from 'react';
import * as Dialog from '../dialog.js';
import { Button } from '../ui/index.js';

/** Open while mounted: the blocker mounts it. Escape, the backdrop and the close button keep editing (`onCancel`). */
export function QuestionFrame({
  title,
  onCancel,
  keep,
  finalFocus,
  actions,
  children,
}: {
  title: string;
  onCancel: () => void;
  /** The keep-editing button, which has the focus as the prompt opens. */
  keep: RefObject<HTMLButtonElement | null>;
  /** Where focus goes as the prompt closes; by default, back where it was when the prompt opened. */
  finalFocus?: Dialog.ContentProps['finalFocus'];
  actions: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => open || onCancel()}>
      <Dialog.Content
        size="sm"
        initialFocus={keep}
        finalFocus={finalFocus}
        // Escape answers this question only: a window it was asked over closes on any Escape the document gets.
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.stopPropagation();
        }}
      >
        <Dialog.Header title={title} closeLabel="Close dialog" />
        <Dialog.Body className="flex flex-col gap-2 text-sm leading-5">{children}</Dialog.Body>
        <Dialog.Footer>{actions}</Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}

/** Asks before a move away drops text that only the form it is typed in can store. */
export function DiscardDialog({
  title,
  discardLabel,
  onDiscard,
  onCancel,
  finalFocus,
  children,
}: {
  title: string;
  discardLabel: string;
  onDiscard: () => void;
  onCancel: () => void;
  finalFocus?: Dialog.ContentProps['finalFocus'];
  children: ReactNode;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <QuestionFrame
      title={title}
      onCancel={onCancel}
      keep={keep}
      finalFocus={finalFocus}
      actions={
        <>
          <Button ref={keep} variant="secondary" size="sm" onClick={onCancel}>
            Keep editing
          </Button>
          <Button variant="danger" size="sm" onClick={onDiscard}>
            {discardLabel}
          </Button>
        </>
      }
    >
      <p className="text-foreground">{children}</p>
    </QuestionFrame>
  );
}
