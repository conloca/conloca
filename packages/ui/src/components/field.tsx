import { createContext, type ReactNode, useContext, useId, useState } from 'react';
import { cn } from './cn.js';

type FieldControl = { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: true };

const FieldContext = createContext<FieldControl>({});

/** The id, description and invalid state of the enclosing `Field`, for its control to spread. Empty outside a Field. */
export function useFieldControl(): FieldControl {
  return useContext(FieldContext);
}

/**
 * A label over one control, with optional help and error under it. Input, Textarea and Select pick up the label's id,
 * the help and error ids and the invalid state on their own. The error is a live alert only when it appears after the
 * first render (a submit), so a form opened with errors does not read them out at once.
 */
export function Field({
  label,
  help,
  error,
  children,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const hasError = error != null && error !== false && error !== '';
  const [hadError, setHadError] = useState(hasError);
  const [announce, setAnnounce] = useState(false);
  if (hadError !== hasError) {
    setHadError(hasError);
    setAnnounce(hasError);
  }
  const describedBy = [help != null ? helpId : null, hasError ? errorId : null].filter(Boolean).join(' ');
  const control: FieldControl = {
    id,
    'aria-describedby': describedBy || undefined,
    'aria-invalid': hasError || undefined,
  };

  return (
    <div className={cn('flex flex-col gap-[6px]', className)}>
      <label htmlFor={id} className="text-sm leading-5 font-medium text-foreground">
        {label}
      </label>
      <FieldContext.Provider value={control}>{children}</FieldContext.Provider>
      {help != null && (
        <p id={helpId} className="text-xs leading-4 text-muted">
          {help}
        </p>
      )}
      {hasError && (
        <p id={errorId} role={announce ? 'alert' : undefined} className="text-xs leading-4 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
