import { describe, expect, test } from 'bun:test';
import { buildSiteUrl, extractPathFromUrl } from '../src/lib/utils.js';
import { configureUI, getUIConfig, setSiteBaseUrl } from '../src/ui-config.js';

describe('Site Base URL', () => {
  describe('buildSiteUrl', () => {
    test('returns path as-is when no base URL configured', () => {
      configureUI({ siteBaseUrl: '' });
      expect(buildSiteUrl('/about')).toBe('/about');
      expect(buildSiteUrl('about')).toBe('about');
    });

    test('handles relative base URLs', () => {
      configureUI({ siteBaseUrl: '/docs' });
      expect(buildSiteUrl('/about')).toBe('/docs/about');
      expect(buildSiteUrl('about')).toBe('/docs/about');
      expect(buildSiteUrl('/')).toBe('/docs/');
    });

    test('handles absolute base URLs', () => {
      configureUI({ siteBaseUrl: 'https://example.com/docs' });
      expect(buildSiteUrl('/about')).toBe('https://example.com/docs/about');
      expect(buildSiteUrl('about')).toBe('https://example.com/docs/about');
      expect(buildSiteUrl('/')).toBe('https://example.com/docs/');
    });

    test('handles trailing slashes in base URL', () => {
      configureUI({ siteBaseUrl: '/docs/' });
      expect(buildSiteUrl('/about')).toBe('/docs/about');

      configureUI({ siteBaseUrl: 'https://example.com/docs/' });
      expect(buildSiteUrl('/about')).toBe('https://example.com/docs/about');
    });

    test('handles missing leading slash in base URL', () => {
      configureUI({ siteBaseUrl: 'docs' });
      expect(buildSiteUrl('/about')).toBe('/docs/about');
    });

    test('ends an address the way the site asks for', () => {
      configureUI({ siteBaseUrl: '/docs', siteTrailingSlash: 'always' });
      expect(['/', '/about', '/v1.2', '/about/', '/about?a=b'].map(buildSiteUrl)).toEqual([
        '/docs/',
        '/docs/about/',
        '/docs/v1.2/',
        '/docs/about/',
        '/docs/about?a=b',
      ]);
      configureUI({ siteBaseUrl: '', siteTrailingSlash: 'always' });
      expect(buildSiteUrl('/about')).toBe('/about/');

      configureUI({ siteBaseUrl: '/docs', siteTrailingSlash: 'never' });
      expect(['/', '/about'].map(buildSiteUrl)).toEqual(['/docs', '/docs/about']);
      configureUI({ siteBaseUrl: 'https://example.com/docs/', siteTrailingSlash: 'never' });
      expect(buildSiteUrl('/')).toBe('https://example.com/docs');
      configureUI({ siteBaseUrl: '/', siteTrailingSlash: 'never' });
      expect(buildSiteUrl('/')).toBe('/');
    });
  });

  describe('setSiteBaseUrl (post-configure override — the preview target)', () => {
    test('overrides the same-origin default so buildSiteUrl opens the site', () => {
      // A host may call configureUI with siteBaseUrl '/' first and set the
      // site's URL later, once it knows it.
      configureUI({ siteBaseUrl: '/' });
      expect(buildSiteUrl('/about')).toBe('/about');

      setSiteBaseUrl('https://acme.example.com');
      expect(getUIConfig().siteBaseUrl).toBe('https://acme.example.com');
      expect(buildSiteUrl('/about')).toBe('https://acme.example.com/about');
    });
  });

  describe('extractPathFromUrl', () => {
    test('returns URL as-is when no base URL configured', () => {
      configureUI({ siteBaseUrl: '' });
      expect(extractPathFromUrl('/about')).toBe('/about');
      expect(extractPathFromUrl('/docs/about')).toBe('/docs/about');
    });

    test('removes relative base URL', () => {
      configureUI({ siteBaseUrl: '/docs' });
      expect(extractPathFromUrl('/docs/about')).toBe('/about');
      expect(extractPathFromUrl('/docs')).toBe('/');
      expect(extractPathFromUrl('/other')).toBe('/other'); // Doesn't match prefix
    });

    test('removes absolute base URL', () => {
      configureUI({ siteBaseUrl: 'https://example.com/docs' });
      expect(extractPathFromUrl('https://example.com/docs/about')).toBe('/about');
      expect(extractPathFromUrl('https://example.com/docs')).toBe('/');
      expect(extractPathFromUrl('/about')).toBe('/about'); // Doesn't match prefix
    });

    test('handles edge cases', () => {
      configureUI({ siteBaseUrl: '/docs/' });
      expect(extractPathFromUrl('/docs/about')).toBe('/about');

      configureUI({ siteBaseUrl: 'docs' });
      expect(extractPathFromUrl('/docs/about')).toBe('/about');
    });
  });

  describe('Integration with UI Config', () => {
    test('siteBaseUrl is accessible from config', () => {
      configureUI({ siteBaseUrl: '/my-site' });
      const config = getUIConfig();
      expect(config.siteBaseUrl).toBe('/my-site');
    });

    test('defaults to empty string', () => {
      configureUI({});
      const config = getUIConfig();
      expect(config.siteBaseUrl).toBe('');
    });
  });
});
