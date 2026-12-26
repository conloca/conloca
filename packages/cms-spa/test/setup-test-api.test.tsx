/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { ContentAPIClient, getContentAPIClient, setContentAPIClient } from '@conloca/content-api-client';
import { getUIConfig, type UIConfig } from '../src/ui-config.js';
import { setupTestAPI } from './test-utils.js';

const answering = (answer: () => Response) => Object.assign(async () => answer(), { preconnect() {} });

describe('the editor config around setupTestAPI', () => {
  let found: UIConfig;

  test('is its own during the test, however often the test calls it', () => {
    found = getUIConfig();
    setupTestAPI();
    setupTestAPI('/other/api');
    expect(getUIConfig().apiBaseUrl).toBe('/other/api');
  });

  test('is back to what it was in the next test', () => {
    expect(getUIConfig()).toBe(found);
  });
});

describe('the answers a test gives the editor', () => {
  const found = globalThis.fetch;

  test('are its own during the test', async () => {
    setupTestAPI();
    setContentAPIClient(new ContentAPIClient({ fetch: answering(() => Response.json({ usage: [] })) }));
    expect(await getContentAPIClient().listFolder()).not.toHaveProperty('folders');
  });

  test('are gone in the next test, whose client asks the fetch that test installs', async () => {
    expect(globalThis.fetch).toBe(found);
    globalThis.fetch = answering(() => Response.json({ assets: [], folders: [] }));
    expect(await getContentAPIClient().listFolder()).toHaveProperty('folders');
  });
});
