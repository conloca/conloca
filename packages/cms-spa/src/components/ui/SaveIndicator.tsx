import { AlertTriangleIcon, Check01Icon, Spinner, X01Icon } from '@conloca/ui';
import type { SaveState } from '../../types.js';
import { cn } from '../../utils/cn.js';

interface SaveIndicatorProps {
  state: SaveState;
  className?: string;
}

export function SaveIndicator({ state, className }: SaveIndicatorProps) {
  const stateConfig = {
    idle: null,
    saving: {
      icon: <Spinner />,
      text: 'Saving...',
      className: 'text-muted',
    },
    saved: {
      icon: <Check01Icon className="h-4 w-4" />,
      text: 'Saved',
      className: 'text-success',
    },
    error: {
      icon: <X01Icon className="h-4 w-4" />,
      text: 'Error',
      className: 'text-danger',
    },
    conflict: {
      icon: <AlertTriangleIcon className="h-4 w-4" />,
      text: 'Conflict',
      className: 'text-warning',
    },
  };

  const config = stateConfig[state];
  if (!config) return null;

  return (
    <div className={cn('flex items-center gap-2', config.className, className)} data-testid={`save-indicator-${state}`}>
      {config.icon}
      <span className="text-sm">{config.text}</span>
    </div>
  );
}
