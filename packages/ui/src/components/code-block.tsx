import type { ReactNode } from 'react';

/** A block of code or log output: mono 12/16 on `bg-subtle`, scrolling sideways instead of wrapping. */
export function CodeBlock({ children }: { children: ReactNode }) {
  return (
    <pre className="font-[family-name:var(--conloca-ds-font-mono)] text-xs leading-4 overflow-x-auto rounded-[8px] bg-subtle px-[12px] py-[8px]">
      {children}
    </pre>
  );
}
