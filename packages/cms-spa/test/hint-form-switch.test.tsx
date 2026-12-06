/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { HintForm } from '../src/components/forms/HintForm.js';

afterEach(cleanup);

const hints = {
  featured: { control: 'switch' as const, label: 'Featured' },
};

describe('HintForm switch fields', () => {
  for (const value of ['false', '0', 1, [], {}]) {
    test(`does not display ${JSON.stringify(value)} as enabled`, () => {
      render(<HintForm hints={hints} values={{ featured: value }} onChange={() => {}} />);
      expect(screen.getByRole('switch', { name: 'Featured' }).getAttribute('aria-checked')).toBe('false');
    });
  }

  test('displays the literal boolean true as enabled', () => {
    render(<HintForm hints={hints} values={{ featured: true }} onChange={() => {}} />);
    expect(screen.getByRole('switch', { name: 'Featured' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('a disabled HintForm', () => {
  test('shows its switch and variant radios as disabled', () => {
    render(
      <HintForm
        disabled
        hints={{
          ...hints,
          size: {
            control: 'variant',
            label: 'Size',
            variants: [
              { id: 'small', label: 'Small', value: 's' },
              { id: 'large', label: 'Large', value: 'l' },
            ],
          },
        }}
        values={{}}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('switch', { name: 'Featured' }).getAttribute('aria-disabled')).toBe('true');
    for (const radio of screen.getAllByRole('radio')) expect(radio.getAttribute('aria-disabled')).toBe('true');
  });
});
