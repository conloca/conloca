import { Tabs as TabsPrimitive } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';

/**
 * The editor segmented control with tab semantics, for a choice that swaps the content below it: `role="tablist"`,
 * arrow keys move and select, each `TabPanel` is a `tabpanel`.
 */
export function Tabs({
  value,
  onValueChange,
  tabs,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  tabs: { value: string; label: ReactNode }[];
  children: ReactNode;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={(next) => onValueChange(String(next))} data-slot="tabs">
      <TabsPrimitive.List
        activateOnFocus
        className="relative inline-flex w-fit items-center gap-[2px] rounded-[14px] bg-segment-track p-[2px]"
      >
        <TabsPrimitive.Indicator className="absolute top-[2px] left-[var(--active-tab-left)] h-7 w-[var(--active-tab-width)] rounded-[12px] bg-segment-indicator shadow-floating transition-[left,width] duration-[110ms] ease-[cubic-bezier(0.56,0,0,0.99)] motion-reduce:transition-none" />
        {tabs.map((tab) => (
          <TabsPrimitive.Tab
            key={tab.value}
            value={tab.value}
            className="relative z-10 inline-flex h-7 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-[12px] px-3 text-sm leading-5 font-medium text-segment transition-colors duration-[110ms] ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {tab.label}
          </TabsPrimitive.Tab>
        ))}
      </TabsPrimitive.List>
      {children}
    </TabsPrimitive.Root>
  );
}

/** The content one tab of `Tabs` shows. */
export function TabPanel({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsPrimitive.Panel value={value} className="mt-4 focus-visible:outline-2 focus-visible:outline-focus">
      {children}
    </TabsPrimitive.Panel>
  );
}
