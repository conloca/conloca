import { Radio as RadioPrimitive } from '@base-ui/react/radio';
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group';
import { type ReactNode, useId } from 'react';
import { cn } from './cn.js';

/** A set of `Radio`s or `ChoiceRow`s; arrow keys move the choice, and a `name` submits it with the form. */
export function RadioGroup({ className, ...props }: RadioGroupPrimitive.Props & { 'aria-label'?: string }) {
  return <RadioGroupPrimitive {...props} className={cn('flex flex-col gap-[8px]', className)} />;
}

const targetClasses =
  'group/radio relative -m-[4px] inline-flex size-[24px] shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-focus';
const dotClasses =
  'pointer-events-none inline-flex size-[16px] items-center justify-center rounded-full bg-panel outline-1 -outline-offset-1 outline-hover-edge group-data-checked/radio:bg-primary group-data-checked/radio:outline-transparent group-data-disabled/radio:bg-subtle group-data-disabled/radio:outline-line';

function Dot({
  value,
  disabled,
  describedBy,
  labelledBy,
  testId,
}: {
  value: string;
  disabled?: boolean;
  describedBy?: string;
  labelledBy?: string;
  testId?: string;
}) {
  return (
    <RadioPrimitive.Root
      value={value}
      disabled={disabled}
      aria-describedby={describedBy}
      aria-labelledby={labelledBy}
      data-testid={testId}
      className={targetClasses}
    >
      <span className={dotClasses}>
        <RadioPrimitive.Indicator className="size-[6px] rounded-full bg-panel" />
      </span>
    </RadioPrimitive.Root>
  );
}

/**
 * One round choice with its label to the right; the whole label picks it. A `description` sits under the label and
 * describes the radio without joining its name.
 */
export function Radio({
  value,
  label,
  description,
  disabled,
}: {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const descriptionId = useId();
  return (
    <div className="flex flex-col">
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Base UI radio inside renders the hidden input this label names */}
      <label className="inline-flex cursor-pointer items-center gap-[8px] text-sm leading-5 text-foreground has-data-disabled:cursor-not-allowed has-data-disabled:text-disabled">
        <Dot value={value} disabled={disabled} describedBy={description != null ? descriptionId : undefined} />
        {label}
      </label>
      {description != null && (
        <span id={descriptionId} className="pl-[24px] text-xs leading-4 text-muted">
          {description}
        </span>
      )}
    </div>
  );
}

/**
 * A selectable row: a radio, a title and an optional line of meta; the chosen row has a 2px primary outline. A
 * `data-testid` lands on the radio.
 */
export function ChoiceRow({
  value,
  title,
  meta,
  disabled,
  'data-testid': testId,
}: {
  value: string;
  title: ReactNode;
  meta?: ReactNode;
  disabled?: boolean;
  'data-testid'?: string;
}) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the Base UI radio inside renders the hidden input this label names
    <label className="flex cursor-pointer items-start gap-[12px] rounded-[12px] bg-panel px-[16px] py-[12px] outline-1 -outline-offset-1 outline-line has-data-checked:outline-2 has-data-checked:-outline-offset-2 has-data-checked:outline-primary has-data-disabled:cursor-not-allowed has-data-disabled:bg-subtle">
      <span className="flex h-5 items-center">
        {/* Named by the title alone; the meta describes it, so it is not read as part of every option's name. */}
        <Dot
          value={value}
          disabled={disabled}
          testId={testId}
          labelledBy={`${id}-title`}
          describedBy={meta != null ? `${id}-meta` : undefined}
        />
      </span>
      <span className="flex min-w-0 flex-col">
        <span id={`${id}-title`} className="text-sm leading-5 font-medium text-foreground">
          {title}
        </span>
        {meta != null && (
          <span id={`${id}-meta`} className="text-xs leading-4 text-muted">
            {meta}
          </span>
        )}
      </span>
    </label>
  );
}
