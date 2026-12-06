import { useEffect, useRef, useState } from 'react';
import { Button } from './button.js';
import { Input } from './input.js';
import { Textarea } from './textarea.js';

const mono = 'font-[family-name:var(--conloca-ds-font-mono)]';

/**
 * A read-only value with a Copy button. The button says "Copied" for 2s once the clipboard took the text; when the
 * clipboard refuses (insecure context, denied permission) it keeps "Copy", selects the text and says so. `onCopied`
 * runs only once the clipboard took the text, for a caller that holds the text until it is copied.
 */
export function CopyField({
  value,
  label,
  copyLabel = 'Copy',
  onCopied,
}: {
  value: string;
  label: string;
  copyLabel?: string;
  onCopied?: () => void;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  // "Copied" and "Copy failed" describe one value: a new value starts over.
  const [copiedValue, setCopiedValue] = useState(value);
  if (copiedValue !== value) {
    setCopiedValue(value);
    setState('idle');
  }
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);

  useEffect(() => {
    if (state !== 'copied') return undefined;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
      onCopied?.();
    } catch {
      setState('failed');
      // Focused, so the selection shows and Cmd/Ctrl+C copies it by hand.
      input.current?.focus();
      input.current?.select();
    }
  }

  return (
    <div className="flex w-full flex-col gap-[6px]">
      <div className="flex items-start gap-[8px]">
        {/* An input drops line breaks, so a multi-line value (a prompt, JSON) gets a textarea. */}
        {value.includes('\n') ? (
          <Textarea
            ref={input}
            rows={4}
            readOnly
            aria-label={label}
            value={value}
            onFocus={(event) => event.currentTarget.select()}
            className={mono}
          />
        ) : (
          <Input
            ref={input}
            size="sm"
            readOnly
            aria-label={label}
            value={value}
            onFocus={(event) => event.currentTarget.select()}
            className={mono}
          />
        )}
        <Button size="sm" variant="secondary" onClick={copy}>
          {state === 'copied' ? 'Copied' : copyLabel}
        </Button>
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-xs leading-4 text-danger">
          Copy failed. The text is selected.
        </p>
      )}
    </div>
  );
}
