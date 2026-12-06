import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Combobox } from '../index.js';

// SSR renders no Base UI popup: filtering and picking are tested in `cms-spa`'s `Combobox.stories.tsx`.
describe('Combobox', () => {
  const options = [
    { value: 'heart', label: 'Heart' },
    { value: 'star', label: 'Star' },
  ];

  it('is a labelled small text field (28px at the default text size) showing the chosen label', () => {
    const html = renderToStaticMarkup(
      <Combobox aria-label="Icon" options={options} value="star" onValueChange={() => {}} />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-label="Icon"');
    expect(html).toContain('h-[1.75rem]');
    expect(html).toContain('value="Star"');
  });

  it('shows a value outside the list as typed', () => {
    const html = renderToStaticMarkup(
      <Combobox aria-label="Icon" options={options} value="custom-icon" onValueChange={() => {}} />,
    );
    expect(html).toContain('value="custom-icon"');
  });

  it('is empty when nothing is chosen', () => {
    const html = renderToStaticMarkup(
      <Combobox aria-label="Icon" placeholder="Pick one" options={options} value={null} onValueChange={() => {}} />,
    );
    expect(html).toContain('placeholder="Pick one"');
    expect(html).toContain('value=""');
  });
});
