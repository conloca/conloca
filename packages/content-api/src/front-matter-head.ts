/**
 * A file's leading front matter block: the line end of its opening `---`, its YAML, the line end of its closing `---`
 * ('' at the end of the file), then the blank lines that set the body apart.
 */
export const BLOCK_RE = /^---(\r?\n)([\s\S]*?\r?\n)---(\r?\n|$)((?:\r?\n)*)/;

/** An MDX file's front matter block as written, through the blank lines before its body; empty when it has none. */
export function frontMatterHead(file: string): string {
  return BLOCK_RE.exec(file)?.[0] ?? '';
}
