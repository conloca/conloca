import * as Dialog from '../dialog.js';
import { Button, CodeBlock, Disclosure } from '../ui/index.js';

export interface ErrorModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  message: string;
  error?: Error | unknown;
  actions?: Array<{
    label: string;
    onClick: () => void;
    variant?: 'primary' | 'secondary' | 'danger';
  }>;
}

/** A modal on the kit Dialog: opened over another one (a leave prompt whose save failed), it stacks on top. */
export function ErrorModal({ isOpen, onClose, title = 'Error', message, error, actions = [] }: ErrorModalProps) {
  const getErrorDetails = () => {
    if (!error) return null;

    if (error instanceof Error) {
      return error.stack || error.message;
    }

    // A message a remote server flattened out of an Error on the way here. Printing
    // it through JSON.stringify would wrap it in quotes for no reason.
    if (typeof error === 'string') return error;

    return JSON.stringify(error, null, 2);
  };

  const errorDetails = isOpen ? getErrorDetails() : null;

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => open || onClose()}>
      <Dialog.Content size="sm">
        <Dialog.Header
          title={
            <>
              {/* Hidden from the name: the title alone names the dialog. */}
              <span aria-hidden="true" className="mb-1 block font-mono text-xs leading-4 uppercase text-danger">
                Error
              </span>
              {title}
            </>
          }
          closeLabel="Close error dialog"
        />
        <Dialog.Body className="flex flex-col gap-4 text-sm leading-5">
          <p className="whitespace-pre-line break-words text-foreground">{message}</p>

          {errorDetails && (
            <Disclosure summary="Show technical details">
              <div className="max-h-40 overflow-y-auto">
                <CodeBlock>{errorDetails}</CodeBlock>
              </div>
            </Disclosure>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          {actions.length > 0 ? (
            actions.map((action) => (
              <Button
                key={action.label}
                variant={action.variant ?? 'secondary'}
                onClick={() => {
                  action.onClick();
                  onClose();
                }}
              >
                {action.label}
              </Button>
            ))
          ) : (
            <Button variant="primary" onClick={onClose}>
              Dismiss
            </Button>
          )}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
