import type { ComponentConfig } from '@puckeditor/core';
import { boundEntries, textField } from '../data-entries';
import { Section } from '../Section';
import { HeadingComponent } from './HeadingComponent';
import { TextComponent } from './TextComponent';

export type TestimonialsProps = {
  heading: string;
};

/**
 * Lists the published entries of the `testimonials` data collection. It reads them as it renders, not in
 * `resolveData`: Puck saves what a resolver returns into the page, where the list would go stale.
 */
export const Testimonials: ComponentConfig<TestimonialsProps> = {
  label: 'Testimonials',
  fields: {
    heading: {
      type: 'text',
      contentEditable: true,
    },
  },
  defaultProps: {
    heading: 'What our customers say',
  },
  render: ({ heading, puck }) => {
    const testimonials = boundEntries(puck, 'testimonials').flatMap((entry) => {
      const quote = textField(entry, 'quote');
      const byline = ['author', 'role', 'company'].flatMap((field) => textField(entry, field) ?? []).join(', ');
      return quote ? [{ id: entry.id, quote, byline }] : [];
    });
    return (
      <Section className="puck-testimonials" maxWidth={'916px'}>
        <div style={{ padding: '48px 0' }}>
          <HeadingComponent text={heading} level="2" size="xl" align="center" />
          {testimonials.length === 0 && puck.isEditing && (
            <TextComponent text="Publish a testimonial in Data to show it here" size="s" color="muted" align="center" />
          )}
          {testimonials.map(({ id, quote, byline }) => (
            <figure key={id} style={{ margin: '32px 0 0' }}>
              <blockquote style={{ margin: 0 }}>
                <TextComponent text={`“${quote}”`} align="center" />
              </blockquote>
              {byline && (
                <figcaption>
                  <TextComponent text={byline} size="s" color="muted" align="center" />
                </figcaption>
              )}
            </figure>
          ))}
        </div>
      </Section>
    );
  },
};
