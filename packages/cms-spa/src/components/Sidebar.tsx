import {
  ConlocaLogo,
  Count,
  Database01Icon,
  DialogClose,
  DialogRoot,
  DialogTitle,
  File01Icon,
  IconButton,
  Image03Icon,
  Layout01Icon,
  Monitor01Icon,
  MoonStarIcon,
  PackageIcon,
  SheetContent,
  Sun01Icon,
  X01Icon,
} from '@conloca/ui';
import { useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { useTheme } from '../hooks/useTheme.js';
import { getUIConfig } from '../ui-config.js';
import { cn } from '../utils/cn.js';
import { GitStatusPanel } from './GitStatusPanel.js';
import { UserAvatar } from './UserAvatar.js';

interface NavItemProps {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  end?: boolean;
  /** Optional right-aligned count badge (e.g. number of pages needing review). */
  badge?: number;
}

function NavItem({ to, icon: Icon, label, end, badge }: NavItemProps) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cn(
          'relative flex h-8 items-center gap-3 rounded-[8px] px-3 text-sm leading-5 font-medium transition-colors duration-[110ms] ease-linear',
          isActive
            ? 'bg-selected text-foreground before:absolute before:inset-y-2 before:left-0 before:w-[2px] before:rounded-full before:bg-primary'
            : 'text-muted hover:bg-hover hover:text-foreground',
        )
      }
    >
      <Icon className="h-4 w-4 flex-shrink-0 text-muted" />
      <span className="flex-1">{label}</span>
      {badge !== undefined && badge > 0 ? (
        <Count value={badge} label={`${badge} pages need review`} className="ml-auto" />
      ) : null}
    </NavLink>
  );
}

const themeOrder = ['system', 'light', 'dark'] as const;
const themeIcons = { system: Monitor01Icon, light: Sun01Icon, dark: MoonStarIcon } as const;
const themeLabels = { system: 'System', light: 'Light', dark: 'Dark' } as const;

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const Icon = themeIcons[theme];

  const cycleTheme = () => {
    const idx = themeOrder.indexOf(theme);
    setTheme(themeOrder[(idx + 1) % themeOrder.length]);
  };

  return (
    <button
      type="button"
      onClick={cycleTheme}
      className="flex items-center justify-center p-2 rounded-md text-muted hover:bg-hover hover:text-foreground transition-colors"
      title={`Theme: ${themeLabels[theme]} (click to cycle)`}
      aria-label={`Theme: ${themeLabels[theme]}`}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function SidebarContent() {
  // When `hosted` is set, the host app owns identity, account, status and
  // theme controls. The embedded SPA only renders those controls when it is
  // the standalone shell.
  const hosted = getUIConfig().hosted === true;
  return (
    <>
      <div className="px-4 py-5 border-b border-line">
        <ConlocaLogo />
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        <NavItem to="/" icon={Layout01Icon} label="Dashboard" end />
        <NavItem to="/pages" icon={File01Icon} label="Pages" />
        <NavItem to="/media" icon={Image03Icon} label="Media" />
        <NavItem to="/fragments" icon={PackageIcon} label="Fragments" />
        <NavItem to="/data" icon={Database01Icon} label="Data" />
      </nav>

      {/* GitStatusPanel is standalone-only: it talks to the local
          content-api git endpoints on a filesystem repo with synchronous
          git ops. When `hosted` is set, the host app brings its own sync
          status surface. Do NOT try to unify them via shared hooks — the
          `hosted` flag is the seam, and it stays the seam. */}
      {!hosted && (
        <div className="px-3 py-3 border-t border-line">
          <GitStatusPanel />
        </div>
      )}

      {!hosted && (
        <div className="px-3 py-3 border-t border-line flex items-center justify-between">
          <UserAvatar />
          <ThemeToggle />
        </div>
      )}
    </>
  );
}

export function Sidebar() {
  return (
    <aside className="hidden md:flex w-60 flex-shrink-0 h-full min-h-0 flex-col border-r border-line bg-panel">
      <SidebarContent />
    </aside>
  );
}

interface SidebarDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SidebarDrawer({ open, onOpenChange }: SidebarDrawerProps) {
  // From md up the static sidebar shows; a drawer still open there would leave its backdrop over the page.
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 768px)');
    const close = () => wide.matches && onOpenChange(false);
    wide.addEventListener('change', close);
    return () => wide.removeEventListener('change', close);
  }, [onOpenChange]);

  return (
    <DialogRoot open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" width="nav" className="md:hidden">
        <DialogTitle className="sr-only">Navigation</DialogTitle>
        <DialogClose
          className="absolute top-3 right-3 z-10"
          render={<IconButton icon={X01Icon} label="Close navigation" size="sm" tooltipSide="bottom" />}
        />
        <SidebarContent />
      </SheetContent>
    </DialogRoot>
  );
}
