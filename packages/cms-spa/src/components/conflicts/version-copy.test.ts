import { describe, expect, test } from 'bun:test';
import { restoredMessage, versionReasonLabel, versionText } from './version-copy.js';

describe('versionReasonLabel', () => {
  test.each([
    ['discard', 'Discarded'],
    ['reset', 'Discarded by a reset'],
    ['delete', 'Deleted'],
    ['pick', 'Not chosen in a clash'],
    ['overwrite', 'Overwritten while editing'],
    ['superseded', 'Older GitHub value'],
    ['upstream', 'Replaced by a GitHub push'],
    ['stale', 'Unsynced edits from an older tab'],
    ['unbased', 'Saved by an older editor'],
    ['refused', 'Not saved after an access change'],
    ['clashed', 'Kept from a clash'],
    ['something-new', 'Saved copy'],
    ['toString', 'Saved copy'],
  ])('%s reads %s', (reason, label) => {
    expect(versionReasonLabel(reason)).toBe(label);
  });
});

describe('restoredMessage', () => {
  test('names the page alone when nothing was kept', () => {
    expect(restoredMessage('Pricing', [])).toBe('Restored Pricing.');
  });
  test('counts fields that kept their newer value, singular and plural', () => {
    expect(restoredMessage('Pricing', ['title'])).toBe(
      'Restored Pricing. 1 field kept its newer value. The version stays in this list.',
    );
    expect(restoredMessage('Pricing', ['a', 'b'])).toBe(
      'Restored Pricing. 2 fields kept their newer value. The version stays in this list.',
    );
  });
});

describe('versionText', () => {
  test('a document reads as it was written, without what only names or dates its file', () => {
    const body = '# Pricing\n\n3 € “each” – naïve & <new>\n\n---\n\nid: stays here';
    const file = `---\nid: pricing\ntitle: Pricing\nmodified: '2026-12-29T14:53:45.474Z'\n---\n${body}\n`;
    expect(versionText(file)).toBe(`title: Pricing\n\n${body}`);
    expect(versionText(file.replaceAll('\n', '\r\n'))).toBe(`title: Pricing\n\n${body.replaceAll('\n', '\r\n')}`);
    expect(versionText(body)).toBe(body);
    expect(versionText('2026')).toBe('2026');
  });
  test("a page and an entry read as the texts in their fields, without the file's own", () => {
    const page = {
      id: 'p1',
      type: 'puck',
      created: '2026-01-01T00:00:00.000Z',
      modified: '2026-01-01T00:00:00.000Z',
      meta: { title: 'Pricing' },
      content: {
        puckData: {
          root: {},
          content: [
            {
              type: 'Text',
              props: { id: 'Text-1', body: '<p>3 &lt; 4 &amp; “naïve”</p><p>Second <b>line</b></p>', order: 2 },
            },
            { type: 'Heading', props: { id: 'Heading-1', heading: 'a <b> c' } },
          ],
        },
      },
    };
    expect(versionText(JSON.stringify(page))).toBe('Pricing\n3 < 4 & “naïve”\nSecond line\na <b> c');
  });
});
