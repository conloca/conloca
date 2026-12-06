import { describe, expect, it } from 'bun:test';
import { menuContentClasses, menuItemClasses } from '../index.js';

// SSR renders no Base UI popup: the open menu and popover are tested in `cms-spa`'s `Menu.stories.tsx` and `Popover.stories.tsx`.
describe('Menu', () => {
  it('the surface is the overlay, radius 12, padding 4, min-width 192', () => {
    for (const token of ['bg-overlay', 'outline-line', 'rounded-[12px]', 'p-1', 'shadow-floating', 'min-w-[192px]']) {
      expect(menuContentClasses).toContain(token);
    }
  });

  it('an item is 32px, radius 8, and highlights with bg-selected', () => {
    for (const token of ['h-8', 'px-2', 'rounded-[8px]', 'data-[highlighted]:bg-selected']) {
      expect(menuItemClasses).toContain(token);
    }
  });
});
