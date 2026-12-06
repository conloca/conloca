import { describe, expect, it } from 'bun:test';
import { popoverContentClasses } from '../index.js';

// SSR renders no Base UI popup: the open popover is tested in `cms-spa`'s `Popover.stories.tsx`.
describe('Popover', () => {
  it('the surface is the overlay, radius 12, padding 12, floating shadow', () => {
    for (const token of ['bg-overlay', 'outline-line', 'rounded-[12px]', 'p-3', 'shadow-floating']) {
      expect(popoverContentClasses).toContain(token);
    }
  });
});
