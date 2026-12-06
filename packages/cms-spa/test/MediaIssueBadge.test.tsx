/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { MediaIssueBadge } from '../src/media/MediaIssueBadge.js';

afterEach(() => {
  cleanup();
});

describe('MediaIssueBadge', () => {
  test('renders nothing when issue is null (no host bridge / healthy asset)', () => {
    const { container } = render(<MediaIssueBadge issue={null} />);
    expect(container.firstChild).toBeNull();
  });

  test('renders the short "Blocked" label for the sm blocked variant', () => {
    render(
      <MediaIssueBadge issue={{ kind: 'blocked', filename: 'foo.jpg', reason: 'Held back by the host.' }} size="sm" />,
    );
    const badge = screen.getByRole('status', { name: /media issue: blocked/i });
    expect(badge.textContent).toBe('Blocked');
  });

  test('renders the short "Oversized" label for the sm oversized variant', () => {
    render(
      <MediaIssueBadge
        issue={{ kind: 'oversized', filename: 'big.png', sizeBytes: 5_000_000, limitBytes: 2_000_000 }}
        size="sm"
      />,
    );
    const badge = screen.getByRole('status', { name: /media issue: oversized/i });
    expect(badge.textContent).toBe('Oversized');
  });

  test("renders the host's full reason for the md blocked variant", () => {
    render(
      <MediaIssueBadge
        issue={{
          kind: 'blocked',
          filename: 'foo.jpg',
          reason: 'Held back by the host: policy violation.',
        }}
        size="md"
      />,
    );
    const badge = screen.getByRole('status');
    expect(badge.textContent).toContain('Blocked');
    expect(badge.textContent).toContain('Held back by the host: policy violation.');
  });

  test('renders the size delta for the md oversized variant', () => {
    render(
      <MediaIssueBadge
        issue={{ kind: 'oversized', filename: 'big.png', sizeBytes: 5_400_000, limitBytes: 2_000_000 }}
        size="md"
      />,
    );
    const badge = screen.getByRole('status');
    expect(badge.textContent).toContain('Oversized');
    expect(badge.textContent).toContain('5.4 MB is over the 2 MB size limit.');
  });

  test('paints blocked in the danger role', () => {
    render(<MediaIssueBadge issue={{ kind: 'blocked', filename: 'foo.jpg', reason: 'r' }} />);
    expect(screen.getByRole('status').className).toContain('bg-danger-subtle text-danger');
  });

  test('paints oversized in the warning role', () => {
    render(<MediaIssueBadge issue={{ kind: 'oversized', filename: 'big.png', sizeBytes: 1, limitBytes: 1 }} />);
    expect(screen.getByRole('status').className).toContain('bg-warning-subtle text-warning');
  });
});
