/** What the library exports but leaves out of its published types. */

import type { NodeRef } from '@mdxeditor/editor';

export { exportMarkdownFromLexical, toMarkdownExtensions$, toMarkdownOptions$ } from '@mdxeditor/editor';

declare module '@mdxeditor/editor' {
  export const toMarkdownExtensions$: NodeRef<ExportMarkdownFromLexicalOptions['toMarkdownExtensions']>;
  export const toMarkdownOptions$: NodeRef<ExportMarkdownFromLexicalOptions['toMarkdownOptions']>;
  export function exportMarkdownFromLexical(options: ExportMarkdownFromLexicalOptions): string;
}
