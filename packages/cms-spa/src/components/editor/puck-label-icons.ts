import {
  CheckCircle01Icon,
  ChevronDownIcon,
  DotpointsIcon,
  type IconComponent,
  Link01Icon,
  SortVerticalIcon,
  Type01Icon,
} from '@conloca/ui';
import type { ComponentConfig, Config, Field, Fields, RootConfig } from '@puckeditor/core';
import { createElement } from 'react';
import { richTextMenusFor } from './puck-richtext-menu.js';

/** The icon from `@conloca/ui` each built-in Puck field type labels itself with. */
const LABEL_ICONS = new Map<Field['type'], IconComponent>([
  ['text', Type01Icon],
  ['textarea', Type01Icon],
  ['number', SortVerticalIcon],
  ['array', DotpointsIcon],
  ['external', Link01Icon],
  ['radio', CheckCircle01Icon],
  ['select', ChevronDownIcon],
]);

function withFieldIcon(field: Field): Field {
  const Icon = LABEL_ICONS.get(field.type);
  const next = field.labelIcon || !Icon ? { ...field } : { ...field, labelIcon: createElement(Icon, { size: 16 }) };
  if (next.type === 'array') next.arrayFields = withFieldIcons(next.arrayFields);
  if (next.type === 'object') next.objectFields = withFieldIcons(next.objectFields);
  if (next.type === 'richtext') {
    const menus = richTextMenusFor(next.options);
    next.renderMenu ??= menus.renderMenu;
    next.renderInlineMenu ??= menus.renderInlineMenu;
  }
  return next;
}

function withFieldIcons(fields: Fields): Fields {
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, withFieldIcon(field)]));
}

/** A `resolveFields` whose result gets label icons; generic so each config keeps its own resolver signature. */
function withResolvedIcons<A extends unknown[]>(resolve: (...args: A) => Fields | Promise<Fields>) {
  return async (...args: A) => withFieldIcons(await resolve(...args));
}

/** A component config whose static fields and `resolveFields` result both get label icons. */
function componentWithIcons(component: ComponentConfig): ComponentConfig {
  const { fields, resolveFields } = component;
  return {
    ...component,
    fields: fields && withFieldIcons(fields),
    ...(resolveFields ? { resolveFields: withResolvedIcons(resolveFields) } : {}),
  };
}

/** The root config, the same way; no root fields means Puck's own default, a text `title`, which gets one too. */
function rootWithIcons(root: RootConfig): RootConfig {
  const { fields, resolveFields } = root;
  return {
    ...root,
    fields: withFieldIcons(fields ?? { title: { type: 'text' } }),
    ...(resolveFields ? { resolveFields: withResolvedIcons(resolveFields) } : {}),
  };
}

/**
 * Gives every field of the site's Puck config an `@conloca/ui` label icon where the site set none. The icon sits on each
 * field definition and Puck's `fieldLabel` override only sees the built label, so the config is the place to set it.
 */
export function withConlocaLabelIcons(config: Config): Config {
  return {
    ...config,
    root: rootWithIcons(config.root ?? {}),
    components: Object.fromEntries(
      Object.entries(config.components).map(([name, component]) => [name, componentWithIcons(component)]),
    ),
  };
}
