import type { ContentFragmentSectionProps } from '@conloca/astro-cms';
import type { ComponentConfig } from '@puckeditor/core';
import { TextComponent } from './TextComponent';

export const ContentFragmentSection: ComponentConfig<ContentFragmentSectionProps> = {
  label: 'Article body',
  // The editor replaces this field with the fragment picker and supplies the rendered fragment.
  fields: { fragmentId: { type: 'text' } },
  defaultProps: { fragmentId: '' },
  render: ({ fragment, puck }) => {
    if (!fragment && !puck.isEditing) return <></>;
    return (
      <article style={{ maxWidth: '916px', margin: '0 auto', paddingInline: '24px' }}>
        {fragment ?? <TextComponent text="Choose a fragment for this article" size="s" color="muted" align="center" />}
      </article>
    );
  },
};
