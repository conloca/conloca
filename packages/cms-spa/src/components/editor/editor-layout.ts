/**
 * Puck's responsive tracks, shared by its live layout variables and the inert loading shell. The live Puck keeps its
 * own plugin rail (a content-sized row on a phone, 68px from 638px), so the shell draws a nav item to size that row
 * and Puck's 68px column. The shell's canvas column is `auto`, as Puck's is, and its header spans the columns as
 * Puck's does, so the header's width and the canvas's share the space with the sidebars the same way. No class here
 * may contain the text `PuckLayout`: main.css styles every element whose class does. Only the sidebar widths reach the
 * live Puck; the rail, rows, canvas gutter and 288px frame are the shell's own copies.
 */
// shortcut: copies Puck 0.23's layout tracks and canvas padding in px (sidebar widths are pinned on the live editor);
// re-measure on any Puck upgrade (the Puck loading stories compare every pane edge).
export const PUCK_LAYOUT_GEOMETRY_CLASS =
  '[--conloca-puck-sidebar-width:0px] [&_[class*="Layout-inner_"]]:[--puck-sidebar-width:var(--conloca-puck-sidebar-width)]! data-[puck-skeleton]:grid data-[puck-skeleton]:grid-cols-1 data-[puck-skeleton]:grid-rows-[min-content_minmax(0,1fr)_0_0_min-content] min-[638px]:[--conloca-puck-sidebar-width:minmax(186px,250px)] min-[638px]:data-[puck-skeleton]:grid-cols-[68px_var(--conloca-puck-sidebar-width)_auto_var(--conloca-puck-right-sidebar-width,var(--conloca-puck-sidebar-width))] min-[638px]:data-[puck-skeleton]:grid-rows-[min-content_minmax(0,1fr)] min-[990px]:[--conloca-puck-sidebar-width:256px] min-[1198px]:[--conloca-puck-sidebar-width:274px] min-[1398px]:[--conloca-puck-sidebar-width:290px] min-[1598px]:[--conloca-puck-sidebar-width:320px]';

/** Where the loading shell draws each Puck pane on those tracks; kept here so the breakpoints live in one place. */
export const PUCK_SKELETON_PANE_CLASS = {
  /** Puck's header is the grid's first row, across every column, so its width counts toward the columns' as Puck's does. */
  header: 'col-span-full row-start-1',
  nav: 'row-start-5 border-t border-line bg-panel pl-[16px] min-[638px]:col-start-1 min-[638px]:row-start-2 min-[638px]:border-t-0 min-[638px]:border-r min-[638px]:pl-0',
  palette:
    'row-start-3 hidden overflow-hidden border-line bg-panel min-[638px]:col-start-2 min-[638px]:row-start-2 min-[638px]:block min-[638px]:border-r min-[638px]:p-4',
  /**
   * Puck's canvas: its controls bar over a frame at least 288px wide, which sets how much room its column takes, in a
   * 16px gutter; from 1198px the gutter is 24px but 8px above the controls bar.
   */
  editor:
    'row-start-2 flex min-h-0 flex-col overflow-hidden bg-page p-[16px] min-[638px]:col-start-3 min-[638px]:row-start-2 min-[1198px]:p-[24px] min-[1198px]:pt-[8px]',
  /** From 1198px Puck drops the frame's minimum width. */
  editorFrame: 'h-full min-h-0 min-w-[288px] min-[1198px]:min-w-0',
  properties:
    'row-start-4 hidden overflow-hidden border-line bg-overlay min-[638px]:col-start-4 min-[638px]:row-start-2 min-[638px]:border-l min-[638px]:p-4',
  /** The properties pane shows only beside a Puck header; embedded Puck keeps that column at zero. */
  propertiesShown: 'min-[638px]:block',
};

/** The fragment editor's live preview pane: beside the editor from `md`, below it in a fixed 40% on narrower screens. */
export const TEXT_EDITOR_PREVIEW_PANE_CLASS =
  'min-w-0 border-line bg-panel md:w-1/2 md:border-l max-md:h-[40%] max-md:border-t';

/** Beside an open preview the empty props panel goes too, so the text keeps the half of the row the preview leaves. */
export const TEXT_EDITOR_ROW_WITH_PREVIEW_CLASS = '[&>.conloca-jsx-props-panel--empty]:hidden';
