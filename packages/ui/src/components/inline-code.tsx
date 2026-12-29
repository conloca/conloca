import type { ReactNode } from 'react';

/** Code inside running text. In a file of its own: only the editor uses it, and the app shell loads `CodeBlock`. */
export function InlineCode({ children }: { children: ReactNode }) {
  return (
    <code className="font-[family-name:var(--conloca-ds-font-mono)] text-xs leading-4 rounded-[4px] bg-subtle px-[4px]">
      {children}
    </code>
  );
}
