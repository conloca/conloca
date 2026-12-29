import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ASTNode } from 'magicast';
import { stripComments } from '../config-text.js';
import { type Node, type ObjectNode, parseConfig, propertyName } from './astro-config.js';
import type { StepResult } from './step.js';

export const CONTENT_SOURCE = '@conloca/astro-cms/node/content';

const IMPORTED = '{ conlocaFragments, conlocaPages }';
const ENTRIES = ['pages: conlocaPages()', '...conlocaFragments()'];

/** The content collections the starter conlocaCMS() options load; no data schemas, so no Typia transform is needed. */
const CONTENT_CONFIG = `import ${IMPORTED} from '${CONTENT_SOURCE}';

export const collections = {
${ENTRIES.map((entry) => `  ${entry},\n`).join('')}};
`;

/** The object of `export const collections = { ... }`; null for anything computed. */
export function collectionsObject(program: Node<'Program'>): ObjectNode | null {
  const init = program.body
    .flatMap((statement) =>
      statement.type === 'ExportNamedDeclaration' && statement.declaration?.type === 'VariableDeclaration'
        ? statement.declaration.declarations
        : [],
    )
    .find((d) => d.id.type === 'Identifier' && d.id.name === 'collections')?.init;
  return init?.type === 'ObjectExpression' ? init : null;
}

/** The source range of a parsed node, or null when its offsets do not point at `opening` in `text`. */
function rangeOf(node: ASTNode, text: string, opening: string): { start: number; end: number } | null {
  const { start, end } = node;
  return typeof start === 'number' && typeof end === 'number' && text.startsWith(opening, start)
    ? { start, end }
    : null;
}

/**
 * The content config with Conloca's import and collections spliced in, every other byte kept; else why connect does
 * not edit it, as the end of a sentence that starts with the file's name.
 */
function withConlocaCollections(source: string): { after: string } | { refusal: string } {
  // Offsets are counted with \n line ends, so a Windows file is edited with those and written back with its own.
  const text = source.replaceAll('\r\n', '\n');
  const windows = text !== source;
  const plain = { refusal: 'has no plain `export const collections = { ... }` connect can edit' };
  if (windows && text.replaceAll('\n', '\r\n') !== source) return plain;
  let program: ASTNode;
  try {
    program = parseConfig(text).$ast;
  } catch {
    return plain;
  }
  const object = program.type === 'Program' ? collectionsObject(program) : null;
  const braces = object === null ? null : rangeOf(object, text, '{');
  if (program.type !== 'Program' || object === null || braces === null) return plain;
  const names = new Set(object.properties.map(propertyName));
  // Conloca's entries go last, so they would replace a `pages` that a spread or a computed key brings in.
  if (names.has(null)) {
    return { refusal: 'builds part of its collections elsewhere, so connect cannot tell whether one is named pages' };
  }
  if (names.has('pages')) {
    return {
      refusal: "already has a collection named pages, the name Conloca's own pages need, so rename yours first",
    };
  }

  const close = braces.end - 1;
  const closeLine = text.lastIndexOf('\n', close - 1) + 1;
  const closeIndent = text.slice(closeLine, close);
  const last = object.properties.at(-1);
  const lastEnd = last?.end ?? braces.start + 1;
  const inserts: { at: number; text: string }[] = [];
  if (closeLine > braces.start && closeIndent.trim() === '') {
    // The closing brace has a line of its own, so each entry gets one, indented like the site's own.
    const own = object.properties
      .map((p) => text.slice(text.lastIndexOf('\n', (p.start ?? 0) - 1) + 1, p.start ?? 0))
      .find((lead) => lead.trim() === '');
    const indent = own ?? `${closeIndent}${/^\t/m.test(text) ? '\t' : '  '}`;
    const comma = last === undefined || stripComments(text.slice(lastEnd, close)).includes(',');
    if (!comma) inserts.push({ at: lastEnd, text: ',' });
    const lines = ENTRIES.map((entry) => `${indent}${entry}`).join(',\n');
    inserts.push({ at: closeLine, text: `${lines}${comma ? ',' : ''}\n` });
  } else {
    const entries = ENTRIES.join(', ');
    inserts.push({ at: lastEnd, text: last === undefined ? ` ${entries} ` : `, ${entries}` });
  }

  const imports = program.body.filter((statement) => statement.type === 'ImportDeclaration');
  const imported = imports.at(-1);
  if (imported === undefined) {
    inserts.push({ at: program.body[0]?.start ?? 0, text: `import ${IMPORTED} from '${CONTENT_SOURCE}';\n\n` });
  } else {
    const range = rangeOf(imported, text, 'import');
    if (range === null) return plain;
    const statement = text.slice(range.start, range.end);
    const quote = statement.includes('"') ? '"' : "'";
    // After a comment that ends the import's line, never inside one that goes on.
    const rest = /^[ \t]*(?:\/\/.*)?(?=\n)/.exec(text.slice(range.end))?.[0] ?? '';
    const line = `import ${IMPORTED} from ${quote}${CONTENT_SOURCE}${quote}${statement.endsWith(';') ? ';' : ''}`;
    inserts.push({ at: range.end + rest.length, text: `\n${line}` });
  }
  // From the end of the file up, so no insert moves the place of the next.
  inserts.sort((a, b) => b.at - a.at);
  const after = inserts.reduce((all, { at, text: added }) => `${all.slice(0, at)}${added}${all.slice(at)}`, text);
  return { after: windows ? after.replaceAll('\n', '\r\n') : after };
}

/**
 * Register Conloca's collections in the content config Astro loads from the source folder `folder`, or write one when
 * the site has none. `needs-you` carries the lines to add by hand.
 */
export async function wireContentConfig(projectDir: string, folder: string): Promise<StepResult> {
  // Lazy, as in doctor: only the commands that read a site's config load @conloca/astro-cms.
  const { findContentConfig, findContentConfigProblem } = await import('@conloca/astro-cms/checks');
  const srcDir = join(projectDir, folder);
  const problem = findContentConfigProblem(srcDir);
  if (problem === null) return { state: 'done', message: '', edits: [] };
  const found = findContentConfig(srcDir);
  const path = found ?? join(srcDir, 'content.config.ts');
  const name = relative(projectDir, path);
  if (found === null) {
    return { state: 'changed', message: `writes ${name}`, edits: [{ path, before: null, after: CONTENT_CONFIG }] };
  }
  const before = await readFile(found, 'utf8');
  const wired = withConlocaCollections(before);
  if ('refusal' in wired) {
    return {
      state: 'needs-you',
      message: `${name} ${wired.refusal}: nothing was installed or changed; add these lines, then run connect again`,
      lines: [
        `import ${IMPORTED} from '${CONTENT_SOURCE}';`,
        '',
        '// in export const collections = { ... }',
        ...ENTRIES.map((entry) => `${entry},`),
      ],
      edits: [],
    };
  }
  return {
    state: 'changed',
    message: `added Conloca's collections to ${name}`,
    edits: [{ path, before, after: wired.after }],
  };
}
