import GithubSlugger, { slug } from 'github-slugger';

/** GitHub's heading rules, with a nonempty fallback and author-supplied ids reserved. */
export function idFor(text: string, slugger: GithubSlugger, reserved: ReadonlySet<string>): string {
  const base = slug(text) || 'section';
  let id = slugger.slug(base);
  while (reserved.has(id)) id = slugger.slug(base);
  return id;
}

/** An anchor id for an outline entry's text, slugged the way headings are, that is none of the taken ids. */
export function outlineIdFor(text: string, taken: Iterable<string>): string {
  return idFor(text, new GithubSlugger(), new Set(taken));
}
