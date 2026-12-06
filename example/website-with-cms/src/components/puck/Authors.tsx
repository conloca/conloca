import type { ComponentConfig } from '@puckeditor/core';
import { boundEntries, textField } from '../data-entries';
import { Section } from '../Section';
import { HeadingComponent } from './HeadingComponent';
import { TextComponent } from './TextComponent';

export type AuthorsProps = {
  heading: string;
};

/** Lists the published entries of the `authors` data collection, read as it renders, like Testimonials. */
export const Authors: ComponentConfig<AuthorsProps> = {
  label: 'Authors',
  fields: {
    heading: {
      type: 'text',
      contentEditable: true,
    },
  },
  defaultProps: {
    heading: 'Meet the authors',
  },
  render: ({ heading, puck }) => {
    const authors = boundEntries(puck, 'authors').flatMap((entry) => {
      const name = textField(entry, 'name');
      return name ? [{ id: entry.id, name, bio: textField(entry, 'bio') }] : [];
    });
    return (
      <Section className="puck-authors" maxWidth={'916px'}>
        <div style={{ padding: '48px 0' }}>
          <HeadingComponent text={heading} level="2" size="xl" align="center" />
          {authors.length === 0 && puck.isEditing && (
            <TextComponent text="Publish an author in Data to show them here" size="s" color="muted" align="center" />
          )}
          {authors.map(({ id, name, bio }) => (
            <div key={id} style={{ marginTop: '32px' }}>
              <HeadingComponent text={name} level="3" size="m" align="center" />
              {bio && <TextComponent text={bio} size="s" color="muted" align="center" />}
            </div>
          ))}
        </div>
      </Section>
    );
  },
};
