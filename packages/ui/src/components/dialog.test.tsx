import { describe, expect, it } from 'bun:test';
import { dialogSizeClasses } from '../index.js';

// SSR renders no Base UI popup: the open dialog is tested in `cms-spa`'s `Dialog.stories.tsx`.
describe('Dialog', () => {
  it('sizes are 400, 520 and 720', () => {
    expect(dialogSizeClasses('sm')).toContain('max-w-[400px]');
    expect(dialogSizeClasses('md')).toContain('max-w-[520px]');
    expect(dialogSizeClasses('lg')).toContain('max-w-[720px]');
  });
});
