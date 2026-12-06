import {
  AlginCenterIcon,
  AlginLeftIcon,
  AlginRight1Icon,
  Bold01Icon,
  DotpointsIcon,
  type IconComponent,
  Italic01Icon,
  SortAscendingIcon,
} from '@conloca/ui';
import { type Field, RichTextMenu } from '@puckeditor/core';
import type { ReactNode } from 'react';

type RichtextField = Extract<Field, { type: 'richtext' }>;
type MenuProps = Parameters<NonNullable<RichtextField['renderMenu']>>[0];
type Editor = NonNullable<MenuProps['editor']>;
type EditorState = NonNullable<MenuProps['editorState']>;
/** The field's `options`: an extension set to `false` is not registered, so its control is not offered. */
type Options = NonNullable<RichtextField['options']>;
type MenuComponent = (props: MenuProps) => ReactNode;

interface ControlSpec {
  Icon: IconComponent;
  /** Puck's own title for the control. */
  title: string;
  run: (editor: Editor) => void;
  active: (state: EditorState) => boolean | undefined;
  can: (state: EditorState) => boolean | undefined;
  /** Whether the field's options offer this control, as Puck's own menu decides. */
  offered: (options: Options) => boolean;
}

/** As Puck's align select: `textAlign: false` offers none, `alignments` a subset, otherwise all four. */
function alignOffered(options: Options, alignment: string): boolean {
  if (options.textAlign === false) return false;
  return !options.textAlign?.alignments || options.textAlign.alignments.includes(alignment);
}

const BOLD: ControlSpec = {
  Icon: Bold01Icon,
  title: 'Bold',
  run: (e) => e.chain().focus().toggleBold().run(),
  active: (s) => s.isBold,
  can: (s) => s.canBold,
  offered: (o) => o.bold !== false,
};
const ITALIC: ControlSpec = {
  Icon: Italic01Icon,
  title: 'Italic',
  run: (e) => e.chain().focus().toggleItalic().run(),
  active: (s) => s.isItalic,
  can: (s) => s.canItalic,
  offered: (o) => o.italic !== false,
};
const LISTS: ControlSpec[] = [
  {
    Icon: DotpointsIcon,
    title: 'Bullet list',
    run: (e) => e.chain().focus().toggleBulletList().run(),
    active: (s) => s.isBulletList,
    can: (s) => s.canBulletList,
    offered: (o) => o.listItem !== false && o.bulletList !== false,
  },
  {
    Icon: SortAscendingIcon,
    title: 'Ordered list',
    run: (e) => e.chain().focus().toggleOrderedList().run(),
    active: (s) => s.isOrderedList,
    can: (s) => s.canOrderedList,
    offered: (o) => o.listItem !== false && o.orderedList !== false,
  },
];
const ALIGNS: ControlSpec[] = [
  {
    Icon: AlginLeftIcon,
    title: 'Align left',
    run: (e) => e.chain().focus().setTextAlign('left').run(),
    active: (s) => s.isAlignLeft,
    can: (s) => s.canAlignLeft,
    offered: (o) => alignOffered(o, 'left'),
  },
  {
    Icon: AlginCenterIcon,
    title: 'Align center',
    run: (e) => e.chain().focus().setTextAlign('center').run(),
    active: (s) => s.isAlignCenter,
    can: (s) => s.canAlignCenter,
    offered: (o) => alignOffered(o, 'center'),
  },
  {
    Icon: AlginRight1Icon,
    title: 'Align right',
    run: (e) => e.chain().focus().setTextAlign('right').run(),
    active: (s) => s.isAlignRight,
    can: (s) => s.canAlignRight,
    offered: (o) => alignOffered(o, 'right'),
  },
];

function controls(specs: ControlSpec[], { editor, editorState }: MenuProps, options: Options): ReactNode {
  return specs
    .filter(({ offered }) => offered(options))
    .map(({ Icon, title, run, active, can }) => (
      <RichTextMenu.Control
        key={title}
        icon={<Icon size={16} />}
        title={title}
        active={editorState ? active(editorState) : false}
        disabled={!editorState || !can(editorState)}
        onClick={(e) => {
          e.stopPropagation();
          if (editor) run(editor);
        }}
      />
    ));
}

/**
 * The field's rich-text menu with `@conloca/ui` icons. Underline, Strikethrough, Justify and the heading select stay
 * Puck's own (no kit icon).
 */
export function ConlocaRichTextMenu({ options = {}, ...props }: MenuProps & { options?: Options }) {
  return (
    <RichTextMenu>
      <RichTextMenu.Group>
        <RichTextMenu.HeadingSelect />
        {controls(LISTS, props, options)}
      </RichTextMenu.Group>
      <RichTextMenu.Group>
        {controls([BOLD, ITALIC], props, options)}
        {options.underline !== false && <RichTextMenu.Underline />}
        {options.strike !== false && <RichTextMenu.Strikethrough />}
      </RichTextMenu.Group>
      <RichTextMenu.Group>
        {controls(ALIGNS, props, options)}
        {alignOffered(options, 'justify') && <RichTextMenu.AlignJustify />}
      </RichTextMenu.Group>
    </RichTextMenu>
  );
}

/** The menu above a rich-text block being edited on the canvas, as Puck's: bold, italic, underline. */
export function ConlocaRichTextInlineMenu({ options = {}, ...props }: MenuProps & { options?: Options }) {
  return (
    <RichTextMenu>
      <RichTextMenu.Group>
        {controls([BOLD, ITALIC], props, options)}
        {options.underline !== false && <RichTextMenu.Underline />}
      </RichTextMenu.Group>
    </RichTextMenu>
  );
}

const menusByOptions = new WeakMap<Options, { renderMenu: MenuComponent; renderInlineMenu: MenuComponent }>();

/**
 * The menus for a field with `options`. Puck's menu props do not carry the field, so each options object gets its own
 * pair, kept per object so a field resolved again keeps the same components and Puck does not remount its menu.
 */
export function richTextMenusFor(options: Options | undefined) {
  if (!options) return { renderMenu: ConlocaRichTextMenu, renderInlineMenu: ConlocaRichTextInlineMenu };
  let menus = menusByOptions.get(options);
  if (!menus) {
    menus = {
      renderMenu: (props) => <ConlocaRichTextMenu {...props} options={options} />,
      renderInlineMenu: (props) => <ConlocaRichTextInlineMenu {...props} options={options} />,
    };
    menusByOptions.set(options, menus);
  }
  return menus;
}
