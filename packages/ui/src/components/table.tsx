import type { ComponentProps } from 'react';
import { cn } from './cn.js';

/** A data table: 14/20 text; header row 36px of mono eyebrows; body rows 44px with a 1px `line` below and `bg-hover`. */
export function Table({ className, ...rest }: ComponentProps<'table'>) {
  return (
    <table
      data-slot="table"
      {...rest}
      className={cn('w-full border-collapse text-sm leading-5 text-foreground', className)}
    />
  );
}

export function TableHead({ className, ...rest }: ComponentProps<'thead'>) {
  return <thead {...rest} className={cn('[&>tr]:h-9', className)} />;
}

export function TableBody({ className, ...rest }: ComponentProps<'tbody'>) {
  return (
    <tbody
      {...rest}
      className={cn(
        '[&>tr]:h-11 [&>tr]:transition-colors [&>tr]:duration-[110ms] [&>tr]:ease-linear [&>tr:hover]:bg-hover',
        className,
      )}
    />
  );
}

export function TableRow({ className, ...rest }: ComponentProps<'tr'>) {
  return <tr {...rest} className={cn('border-b border-line', className)} />;
}

export function TableHeaderCell({ className, ...rest }: ComponentProps<'th'>) {
  return (
    <th
      scope="col"
      {...rest}
      className={cn(
        'px-4 text-left align-middle font-mono text-xs leading-4 font-normal uppercase text-muted',
        className,
      )}
    />
  );
}

export function TableCell({ className, ...rest }: ComponentProps<'td'>) {
  return <td {...rest} className={cn('px-4 py-2 align-middle', className)} />;
}
