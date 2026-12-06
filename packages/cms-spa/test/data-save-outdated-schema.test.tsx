/// <reference lib="dom" />
/**
 * A site whose `dataSchemas` entry is not a generated host schema.
 *
 * The editor receives `dataSchemas` from the site's own bundle at runtime, so what arrives can
 * be an entry written before the generated-contract format (a validator-library object with no
 * `metadata`). The data editor's form used to throw "Cannot read properties of undefined (reading
 * 'schema')" on such an entry, which unmounted the whole CMS.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { DataOverview } from '../src/components/data/DataOverview.js';
import { SchemaForm } from '../src/components/forms/SchemaForm.js';
import type { HostSchema } from '../src/host-schema.js';
import { bioFields } from './fixtures/typia/host-schemas.js';
import { setupTestAPI, testApi } from './test-utils.js';

/** What a site's bundle can export under a schema name: members of a generated schema, or none of them. */
interface BundleExport {
  parse?: () => object;
  shape?: object;
  validate?: HostSchema['validate'];
  metadata?: object;
}

/**
 * A bundle export typed as the `HostSchema` the editor declares. A bundle is untyped at runtime,
 * so the fixtures below model values the type forbids on purpose.
 */
function bundleSchema(exported: BundleExport): HostSchema {
  // SAFETY: deliberately false, the tests feed the editor what a stale site bundle can export.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- same reason as the SAFETY note.
  return exported as HostSchema;
}

/** What a site bundle built before the generated contract exports: a parser with a `shape`, no `metadata`. */
const outdatedSchema = bundleSchema({ parse: () => ({}), shape: { name: { type: 'string' } } });

afterEach(() => {
  cleanup();
  testApi?.clear();
});

describe('an entry of a collection whose schema is not a generated host schema', () => {
  test("opens in its panel, which says in a marketer's words that the site's code needs an update, with no Save", async () => {
    setupTestAPI();
    const created = await testApi.createContent({
      kind: 'data',
      collection: 'authors',
      type: 'json',
      name: 'anna',
      meta: { title: 'Anna' },
      locales: { en: { meta: { title: 'Anna' }, content: { data: { name: 'Anna' } } } },
    });
    const router = createMemoryRouter(
      [{ path: '/data', element: <DataOverview dataSchemas={{ authors: outdatedSchema }} /> }],
      { initialEntries: [`/data?entry=${created.id}`] },
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const panel = await screen.findByTestId('edit-data-dialog');
    const notice = await within(panel).findByTestId('schema-form-outdated-schema');
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.textContent).toBe(
      "This form cannot be shown.The site's code needs an update before these fields can be edited here.",
    );
    expect(within(panel).queryByRole('button', { name: 'Save' })).toBeNull();
  });
});

describe('SchemaForm given a schema that is not a generated host schema', () => {
  test.each([
    ['has no metadata', outdatedSchema],
    ['has empty metadata', bundleSchema({ validate: bioFields.validate, metadata: {} })],
  ])('renders the notice instead of throwing when the schema %s', (_name, schema) => {
    render(<SchemaForm schema={schema} values={{}} onChange={() => {}} />);

    expect(screen.getByTestId('schema-form-outdated-schema')).toBeTruthy();
  });
});
