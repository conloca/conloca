import { describe, expect, it } from 'bun:test';
import { sheetWidthClasses } from '../index.js';

// SSR renders no Base UI popup, so the widths are tested through their class getter.
describe('Sheet', () => {
  it('widths are 320, 280 and 520', () => {
    expect(sheetWidthClasses('panel')).toBe('w-[320px]');
    expect(sheetWidthClasses('nav')).toBe('w-[280px]');
    expect(sheetWidthClasses('data')).toBe('w-[520px]');
  });
});
