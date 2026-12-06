import { ConlocaLogo, IconButton, Menu01Icon } from '@conloca/ui';

interface MobileTopBarProps {
  onMenuClick: () => void;
}

export function MobileTopBar({ onMenuClick }: MobileTopBarProps) {
  return (
    <header className="md:hidden flex h-12 min-w-0 shrink-0 items-center gap-3 overflow-hidden px-3 border-b border-line bg-panel">
      <IconButton icon={Menu01Icon} size="md" label="Open navigation" tooltipSide="bottom" onClick={onMenuClick} />
      <ConlocaLogo />
    </header>
  );
}
