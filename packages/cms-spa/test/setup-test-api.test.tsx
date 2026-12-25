/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { getUIConfig, type UIConfig } from '../src/ui-config.js';
import { setupTestAPI } from './test-utils.js';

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
