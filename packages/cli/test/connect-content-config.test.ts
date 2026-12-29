import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { wireContentConfig } from '../src/lib/connect/content-config.js';

let dir = '';

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function wire(text: string, file = 'src/content.config.ts') {
  dir = await mkdtemp(join(tmpdir(), 'conloca-content-config-'));
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeFile(join(dir, file), text);
  return wireContentConfig(dir, 'src');
}

const OWN = `// @ts-check
import { defineCollection } from "astro:content" // Astro's own API
import { glob } from "astro/loaders"

/* everything under posts */
const posts = defineCollection({
    loader: glob({ base: "./posts",   pattern: "**/*.md" }), // aligned by hand
})

export const collections = {
    posts, // the posts
    "case-studies": posts // no comma here
    // more to come
}
`;

describe('wireContentConfig', () => {
  test('adds only its own lines to several collections with comments, in the quotes, indent and commas of the file', async () => {
    const result = await wire(OWN, 'src/content.config.mjs');
    expect(result.state).toBe('changed');
    expect(result.edits).toEqual([
      {
        path: join(dir, 'src/content.config.mjs'),
        before: OWN,
        after: OWN.replace(
          'from "astro/loaders"\n',
          'from "astro/loaders"\nimport { conlocaFragments, conlocaPages } from "@conloca/astro-cms/node/content"\n',
        )
          .replace('posts // no comma here', 'posts, // no comma here')
          .replace(
            '    // more to come\n',
            '    // more to come\n    pages: conlocaPages(),\n    ...conlocaFragments()\n',
          ),
      },
    ]);
  });

  test('keeps an inline collections object inline, below code indented with tabs', async () => {
    const text = `import { defineCollection } from 'astro:content';

const blog = defineCollection({
\tschema: ({ image }) =>
\t\tz.object({
\t\t\thero: image(),
\t\t}),
});

export const collections = { blog };
`;
    const after = (await wire(text)).edits[0]?.after;
    expect(after).toBe(
      text
        .replace(
          "'astro:content';\n",
          "'astro:content';\nimport { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';\n",
        )
        .replace('{ blog }', '{ blog, pages: conlocaPages(), ...conlocaFragments() }'),
    );
  });

  test('keeps Windows line ends', async () => {
    const text = "import { a } from './a';\r\n\r\nexport const collections = {\r\n\ta,\r\n};\r\n";
    expect((await wire(text, 'src/content.config.js')).edits[0]?.after).toBe(
      "import { a } from './a';\r\nimport { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';\r\n\r\nexport const collections = {\r\n\ta,\r\n\tpages: conlocaPages(),\r\n\t...conlocaFragments(),\r\n};\r\n",
    );
  });

  test('fills an empty collections object of a file with no imports', async () => {
    expect(
      (await wire('// @ts-check\nexport const collections = {};\n', 'src/content.config.mts')).edits[0]?.after,
    ).toBe(
      "// @ts-check\nimport { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';\n\nexport const collections = { pages: conlocaPages(), ...conlocaFragments() };\n",
    );
  });

  test.each([
    ['exports collections apart', 'const collections = { a };\nexport { collections };\n', 'no plain'],
    ['builds collections with a call', 'export const collections = make();\n', 'no plain'],
    ['spreads collections that may hold pages', 'export const collections = { a, ...more() };\n', 'elsewhere'],
    ['has a pages collection of its own', 'export const collections = { pages: a };\n', 'named pages'],
    ['does not parse', 'export const collections = {\n', 'no plain'],
  ])('names the lines to add, and edits nothing, when the file %s', async (_, text, reason) => {
    const result = await wire(text);
    expect(result).toMatchObject({ state: 'needs-you', edits: [] });
    expect(result.message).toContain('src/content.config.ts');
    expect(result.message).toContain(reason);
    expect(result.lines).toContain("import { conlocaFragments, conlocaPages } from '@conloca/astro-cms/node/content';");
    expect(result.lines).toContain('pages: conlocaPages(),');
    expect(result.lines).toContain('...conlocaFragments(),');
  });
});
