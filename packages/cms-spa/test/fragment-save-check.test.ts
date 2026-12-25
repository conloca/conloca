import { afterEach, expect, test } from 'bun:test';
import { EMPTY_FRAGMENT_VOCABULARY } from '@conloca/mdx/render';
import {
  checkDocumentSave,
  checkFragmentSave,
  fragmentPropSpecs,
} from '../src/components/editor/fragment-save-check.js';
import { setSiteRender } from '../src/site-render.js';

afterEach(() => {
  Reflect.deleteProperty(window, '__SITE_RENDER_STATE__');
});

test("while the site's components do not load, only text that uses one is refused, with the reason", () => {
  setSiteRender({ loadError: 'src/fragment-components.tsx:5:17: Unexpected token' });
  const reason = "The site's component list could not be loaded: src/fragment-components.tsx:5:17: Unexpected token";

  expect(checkFragmentSave('Closed on Monday.\n', EMPTY_FRAGMENT_VOCABULARY, [])).toBeUndefined();
  expect(checkFragmentSave('<Callout />\n', EMPTY_FRAGMENT_VOCABULARY, [])?.message).toBe(
    `Fragments can't use <Callout> (line 1). ${reason}`,
  );
  expect(checkDocumentSave('Closed on Monday.\n')).toBeUndefined();
  expect(checkDocumentSave('<Callout />\n')?.message).toBe(`Document pages can't use <Callout> (line 1). ${reason}`);
});

test('fragmentPropSpecs maps every prop type to its spec and string options to their values', () => {
  expect(
    fragmentPropSpecs([
      {
        name: 'Card',
        kind: 'flow',
        props: [
          {
            name: 'tone',
            type: 'string',
            required: true,
            label: 'Tone',
            options: [
              { value: 'info', label: 'Info' },
              { value: 'warn', label: 'Warn' },
            ],
          },
          { name: 'title', type: 'string' },
          { name: 'count', type: 'number', defaultValue: 1 },
          { name: 'open', type: 'boolean' },
          { name: 'tags', type: 'list', of: { type: 'string' } },
          {
            name: 'link',
            type: 'object',
            required: true,
            fields: { href: { type: 'string', required: true }, items: { type: 'list', of: { type: 'number' } } },
          },
        ],
      },
      { name: 'Bare', kind: 'text' },
      { name: 'Snippet', kind: 'snippet', insert: { label: 'Snippet' }, content: 'x' },
    ]),
  ).toEqual({
    Card: {
      tone: { type: 'string', options: ['info', 'warn'], required: true },
      title: { type: 'string' },
      count: { type: 'number' },
      open: { type: 'boolean' },
      tags: { type: 'list', of: { type: 'string' } },
      link: {
        type: 'object',
        required: true,
        fields: { href: { type: 'string', required: true }, items: { type: 'list', of: { type: 'number' } } },
      },
    },
    Bare: {},
  });
});
