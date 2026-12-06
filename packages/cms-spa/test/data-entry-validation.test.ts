import { describe, expect, test } from 'bun:test';
import { entryFieldErrors, heldProblems, validateEntryData } from '../src/utils/data-entry-validation.js';

import { fieldRuleFields, navigationFields, requiredBio } from './fixtures/typia/host-schemas.js';

/** What the form says on a field whose value the site's schema refuses: plain words, never the schema's notation. */
describe('a refused value’s message', () => {
  test.each([
    ['name', undefined, 'Required'],
    ['name', '', 'Required'],
    ['code', 'abcdefg', 'Use 5 characters or fewer'],
    ['slug', 'ab', 'Use at least 3 characters'],
    ['contact', 'nope', 'Enter an email address, like name@example.com'],
    ['homepage', 'nope', 'Enter a full web address, starting with https://'],
    ['website', 'nope', 'Enter a full web address, starting with https://'],
    ['startsAt', 'tomorrow', 'Enter a date and time'],
    ['birthday', 'nope', 'Enter a date, like 2026-03-15'],
    ['rating', 0, 'Enter 1 or more'],
    ['rating', 9, 'Enter 5 or less'],
    ['above', 0, 'Enter more than 0'],
    ['below', 10, 'Enter less than 10'],
    ['step', 7, 'Enter a multiple of 5'],
    ['count', 1.5, 'Enter a whole number'],
    ['count', -1, 'Enter 0 or more'],
    ['kind', 'text', 'Choose one of: Boolean, Number'],
    ['price', 'a', 'Enter a number'],
    ['featured', 'yes', 'Choose yes or no'],
    ['audience', 'qa', 'Choose one of: Dev, Ops'],
    ['sku', 'abc', "This isn't in the format this field needs"],
    ['labels', [1], "Something inside this field can't be saved as it is"],
    ['note', 5, "This value can't be saved as it is"],
    ['seo', {}, "Only the site's code can change Seo for now"],
  ])('for %s = %j is %p', (field, value, message) => {
    const values = { name: 'Ann', [field]: value };
    if (value === undefined) delete values[field];

    expect(entryFieldErrors(fieldRuleFields, values)).toEqual({ [field]: message });
  });
});

describe('the banner a refused Save shows', () => {
  test('names the fields to fix by their labels, in form order', () => {
    expect(validateEntryData(requiredBio, { email: 'nope' })).toBe('Not saved: fix Name, Email');
  });

  test('says when only the site’s code can change what is refused', () => {
    expect(validateEntryData(navigationFields, { title: 'Main', seo: { title: 'S' } })).toBe(
      "Not saved: only the site's code can change Menu for now",
    );
  });

  test('says nothing when the entry passes', () => {
    expect(validateEntryData(requiredBio, { name: 'Ann' })).toBeNull();
  });
});

describe('a held value’s message', () => {
  test('is its own field’s, held keys in form order, and the first problem is the one to fix', () => {
    const held = heldProblems(requiredBio, { email: 'nope' }, ['email', 'name']);
    expect(Object.entries(held.fields)).toEqual([
      ['name', 'Required'],
      ['email', 'Enter an email address, like name@example.com'],
    ]);
    expect(held.fix).toEqual({ label: 'Name', locked: false });
  });

  test('held over a problem in another field, names that field to fix first', () => {
    expect(heldProblems(requiredBio, { email: 'ann@example.com' }, ['email'])).toEqual({
      fields: { email: 'Not saved: fix Name first' },
      fix: { label: 'Name', locked: false },
    });
  });

  test('held over a field only the site’s code can change, says so', () => {
    expect(heldProblems(navigationFields, { title: 'Main nav', seo: { title: 'S' } }, ['title'])).toEqual({
      fields: { title: "Only the site's code can change Menu for now" },
      fix: { label: 'Menu', locked: true },
    });
  });
});
