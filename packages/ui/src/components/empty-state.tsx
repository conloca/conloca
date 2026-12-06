import type { ReactNode } from 'react';
import { cn } from './cn.js';

/**
 * A left-aligned column (max 480): optional mono eyebrow (`text-danger` for errors), title 24/32 600, description
 * 14/20 `text-muted`, then the actions, primary first. No icon, no tinted circle, no box.
 */
export function EmptyState({
  eyebrow,
  tone = 'default',
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: ReactNode;
  tone?: 'default' | 'danger';
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div data-slot="empty-state" className={cn('flex max-w-[480px] flex-col items-start gap-2 text-left', className)}>
      {eyebrow ? (
        <p className={cn('font-mono text-xs leading-4 uppercase', tone === 'danger' ? 'text-danger' : 'text-muted')}>
          {eyebrow}
        </p>
      ) : null}
      <h2 className="text-2xl leading-8 font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
      {description ? <p className="max-w-[60ch] text-sm leading-5 text-muted">{description}</p> : null}
      {actions ? <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
