import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button, type ButtonSize, type ButtonVariant, buttonClasses } from '../index.js';

describe('Button', () => {
  it('renders a type=button by default', () => {
    expect(renderToStaticMarkup(<Button>Go</Button>)).toContain('type="button"');
  });

  it('primary draws the primary role', () => {
    const markup = renderToStaticMarkup(<Button>Go</Button>);
    expect(markup).toContain('bg-primary');
    expect(markup).toContain('text-on-primary');
  });

  it('danger draws the danger fill', () => {
    expect(renderToStaticMarkup(<Button variant="danger">Delete</Button>)).toContain('bg-danger');
  });

  it('buttonClasses matches what Button renders', () => {
    const variants: ButtonVariant[] = ['primary', 'secondary', 'ghost', 'danger', 'link'];
    const sizes: ButtonSize[] = ['md', 'sm'];
    for (const variant of variants) {
      for (const size of sizes) {
        const markup = renderToStaticMarkup(
          <Button variant={variant} size={size}>
            Go
          </Button>,
        );
        expect(markup).toContain(`class="${buttonClasses({ variant, size }).replace(/&/g, '&amp;')}"`);
      }
    }
  });

  it('keeps the disabled attribute', () => {
    expect(renderToStaticMarkup(<Button disabled>Go</Button>)).toContain('disabled=""');
  });

  it('keeps an explicit type="submit" so a form submits', () => {
    expect(renderToStaticMarkup(<Button type="submit">Save</Button>)).toContain('type="submit"');
  });

  it('appends the consumer className to its own classes', () => {
    const markup = renderToStaticMarkup(<Button className="custom-anchor">Go</Button>);
    expect(markup).toContain('custom-anchor');
    expect(markup).toContain('bg-primary');
  });

  it('a link button is at least 24 px tall', () => {
    expect(renderToStaticMarkup(<Button variant="link">Back</Button>)).toContain('min-h-6');
  });
});

describe('Button focusable while disabled', () => {
  it('a secondary button disabled with focusableWhenDisabled stays in the tab order and greys its text', () => {
    const markup = renderToStaticMarkup(
      <Button variant="secondary" disabled focusableWhenDisabled>
        Save
      </Button>,
    );
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).not.toMatch(/\sdisabled=""/);
    expect(buttonClasses({ variant: 'secondary' })).toContain('aria-disabled:text-disabled');
  });
});
