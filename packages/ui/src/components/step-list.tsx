import type { ReactNode } from 'react';
import { Check01Icon } from '../icons/check-01.js';
import { CircleIcon } from '../icons/circle.js';
import { X01Icon } from '../icons/x-01.js';
import { cn } from './cn.js';

export interface Step {
  key: string;
  state: 'done' | 'failed' | 'pending';
  /** A heading the caller picks the level of, or plain text. */
  title: ReactNode;
  /** The state in words; defaults to Done, Failed or Pending, so the icon's colour is never the only cue. */
  status?: ReactNode;
  detail?: ReactNode;
  action?: ReactNode;
}

const marks = {
  done: { Icon: Check01Icon, tone: 'text-success', word: 'Done' },
  failed: { Icon: X01Icon, tone: 'text-danger', word: 'Failed' },
  pending: { Icon: CircleIcon, tone: 'text-muted', word: 'Pending' },
} as const;

/** Ordered steps: a 16px state icon, the title 14/20 500, the state in text, detail 12/16 `text-muted`, an action. */
export function StepList({ steps }: { steps: readonly Step[] }) {
  return (
    <ol data-slot="step-list" className="flex flex-col gap-4">
      {steps.map((step) => {
        const { Icon, tone, word } = marks[step.state];
        return (
          <li key={step.key} data-state={step.state} className="flex gap-3">
            <Icon size={16} aria-hidden="true" className={cn('mt-0.5 shrink-0', tone)} />
            <div className="flex min-w-0 flex-col gap-1">
              <div className="text-sm leading-5 font-medium text-foreground">{step.title}</div>
              <p className="text-sm leading-5 text-foreground">{step.status ?? word}</p>
              {step.detail ? (
                <div className="flex flex-col gap-1 text-xs leading-4 text-muted">{step.detail}</div>
              ) : null}
              {step.action}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
