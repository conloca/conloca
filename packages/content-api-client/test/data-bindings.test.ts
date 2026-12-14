import { expect, it, mock, spyOn } from 'bun:test';
import { ContentAPIClient } from '../src/client.js';
import { buildRouteData } from '../src/data-bindings.js';
import { mockContentManifest, mockLocalizedEntry } from '../src/test-helpers.js';

it('reads each data entry body from its listed manifest', async () => {
  const client = new ContentAPIClient();
  const items = ['one', 'two'].map((id) => {
    const entry = mockContentManifest({ id, kind: 'data', collection: 'team', type: 'json' });
    if (!entry.locales.en) throw new Error('Expected an English test entry');
    entry.locales.en.name = id;
    return entry;
  });
  client.getData = mock(async () => ({ items, total: items.length }));
  const readBody = spyOn(client, 'getLocalizedWithManifest').mockResolvedValue(mockLocalizedEntry());
  const getLocalized = spyOn(client, 'getLocalized').mockResolvedValue(null);
  await buildRouteData(client, 'pages', {
    siteName: 'default',
    locale: 'en',
    routes: { pages: { collections: ['team'] } },
  });
  expect(readBody).toHaveBeenCalledTimes(items.length);
  for (const item of items) expect(readBody).toHaveBeenCalledWith(item, 'en');
  expect(getLocalized).not.toHaveBeenCalled();
});
