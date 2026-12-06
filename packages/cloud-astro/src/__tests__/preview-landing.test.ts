import { describe, expect, it } from 'bun:test';
import { renderNoPreviewLanding, renderPreviewUnavailable, renderShareEnded } from '../preview/landing.js';

const pages = {
  'no preview': renderNoPreviewLanding({ pathname: '/blog', saasEndpoint: 'https://cms.example.test' }),
  unavailable: renderPreviewUnavailable({ retryHref: '/blog', exitHref: '/exit' }),
  ended: renderShareEnded('grant-expired', { sharedBy: 'Ana', liveHref: '/blog' }),
};

describe('preview landing pages', () => {
  for (const [name, response] of Object.entries(pages)) {
    it(`${name} draws in the Conloca type and colours, light and dark`, async () => {
      const html = await response.clone().text();
      expect(html).toContain('font-family: "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif');
      expect(html).toContain('prefers-color-scheme: dark');
      expect(html).toContain('aria-label="Conloca"');
      expect(html).not.toContain('#1a1a1a');
      expect(html).not.toContain('#0891b2');
    });
  }
});
