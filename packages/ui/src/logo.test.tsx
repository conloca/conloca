import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConlocaLogo } from './logo.js';

describe('ConlocaLogo', () => {
  it('ConlocaLogo is an image named Conloca with a currentColor wordmark and the lime mark', () => {
    const markup = renderToStaticMarkup(<ConlocaLogo />);
    expect(markup).toStartWith('<span role="img" aria-label="Conloca"');
    expect(markup).toContain('currentColor');
    expect(markup).toContain('#BBF451');
  });
});
