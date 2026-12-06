/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render, screen } from '@testing-library/react';
import { AssetScopePill } from '../src/media/AssetScopePill.js';
import { configureUI } from '../src/ui-config.js';

afterEach(() => {
  cleanup();
  configureUI({});
});

describe('AssetScopePill', () => {
  test('renders nothing when scope is null (no host bridge installed)', () => {
    const { container } = render(<AssetScopePill scope={null} />);
    // Empty when there's no scope — the AssetCard / AssetDetailSidebar
    // call sites render this unconditionally and rely on it to
    // disappear in astro-cms / local dev.
    expect(container.firstChild).toBeNull();
  });

  test('renders the "Branch only" label for scope=branch', () => {
    render(<AssetScopePill scope="branch" />);
    const pill = screen.getByRole('status', { name: /asset scope: branch only/i });
    expect(pill.textContent).toBe('Branch only');
  });

  test('renders the "Published" label for scope=published', () => {
    render(<AssetScopePill scope="published" />);
    const pill = screen.getByRole('status', { name: /asset scope: published/i });
    expect(pill.textContent).toBe('Published');
  });

  test('uses the host pageStatusLabels override for the published label', () => {
    configureUI({ pageStatusLabels: { published: 'Published to GitHub' } });
    render(<AssetScopePill scope="published" />);
    const pill = screen.getByRole('status', { name: /asset scope: published to github/i });
    expect(pill.textContent).toBe('Published to GitHub');
  });

  test('paints branch in the warning role (work in flight)', () => {
    render(<AssetScopePill scope="branch" />);
    expect(screen.getByRole('status').className).toContain('bg-warning-subtle text-warning');
  });

  test('paints published in the success role (live)', () => {
    render(<AssetScopePill scope="published" />);
    expect(screen.getByRole('status').className).toContain('bg-success-subtle text-success');
  });
});
