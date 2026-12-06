import { ArrowLeftIcon, Copy01Icon, type IconComponent, Trash01Icon } from '@conloca/ui';
import { ActionBar } from '@puckeditor/core';
import { Children, cloneElement, isValidElement, type ReactNode } from 'react';

/** Puck's lucide action icons by `displayName`, and the `@conloca/ui` icon each becomes. */
const ACTION_ICONS = new Map([
  ['Copy', Copy01Icon],
  ['Trash', Trash01Icon],
]);

function iconName(icon: ReactNode): string | undefined {
  if (!isValidElement(icon)) return undefined;
  // lucide icons are forwardRef objects, which React's element type does not describe.
  const type: unknown = icon.type;
  if (typeof type !== 'object' || type === null || !('displayName' in type)) return undefined;
  return typeof type.displayName === 'string' ? type.displayName : undefined;
}

/**
 * Puck's own action, with its label and dispatch kept, drawing the `@conloca/ui` icon instead of Puck's. Anything else
 * Puck puts in the bar (the inline rich-text menu) passes through.
 */
function withConlocaIcon(action: ReactNode, Icon?: IconComponent): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(action)) return action;
  const name = iconName(action.props.children);
  const Next = Icon ?? (name ? ACTION_ICONS.get(name) : undefined);
  return Next ? cloneElement(action, undefined, <Next size={16} />) : action;
}

/** Puck's `actionBar` override: Puck's layout with select parent, duplicate and delete drawn with `@conloca/ui` icons. */
export function PuckActionBar({
  label,
  parentAction,
  children,
}: {
  label?: string;
  parentAction: ReactNode;
  children: ReactNode;
}) {
  return (
    <ActionBar>
      <ActionBar.Group>
        {withConlocaIcon(parentAction, ArrowLeftIcon)}
        {label && <ActionBar.Label label={label} />}
      </ActionBar.Group>
      <ActionBar.Group>{Children.map(children, (child) => withConlocaIcon(child))}</ActionBar.Group>
    </ActionBar>
  );
}
