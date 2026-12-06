/**
 * Types for the `./tokens.css` and `./fonts.css` exports. A stylesheet is
 * imported only for its side effect, and bundlers give it no value, so this
 * module declares no value: its one export is this type, which says so.
 */
export type Stylesheet = never;
