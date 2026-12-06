import type { ReactNode } from 'react';

const mono = 'font-[family-name:var(--conloca-ds-font-mono)] text-xs leading-4';

/** A block of code or log output: mono 12/16 on `bg-subtle`, scrolling sideways instead of wrapping. */
export function CodeBlock({ children }: { children: ReactNode }) {
  return <pre className={`${mono} overflow-x-auto rounded-[8px] bg-subtle px-[12px] py-[8px]`}>{children}</pre>;
}

/** Code inside running text. */
export function InlineCode({ children }: { children: ReactNode }) {
  return <code className={`${mono} rounded-[4px] bg-subtle px-[4px]`}>{children}</code>;
}
