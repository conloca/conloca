import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ListSelect } from '../index.js';

// SSR renders no Base UI popup: the open list is tested in `cms-spa`'s `LocaleSelector.stories.tsx`.
describe('ListSelect', () => {
  const html = renderToStaticMarkup(
    <ListSelect
      aria-label="Locale"
      value="nl"
      onValueChange={() => {}}
      options={[
        { value: 'en', label: 'English' },
        { value: 'nl', label: 'Nederlands' },
      ]}
    />,
  );

  it('the trigger is a small secondary button labelled for its list, showing the current label and a chevron', () => {
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Locale"');
    for (const token of ['h-[1.75rem]', 'bg-panel', 'outline-line', 'hover:bg-hover']) expect(html).toContain(token);
    expect(html).toContain('Nederlands');
    expect(html).toContain('<svg');
  });
});
