import { describe, expect, it } from 'bun:test';
import { Bold01Icon } from '@conloca/ui';
import { defaultSvgIcons, type IconKey } from '@mdxeditor/editor';
import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EDITOR_ICONS, iconComponentFor } from './editor-icons.js';

const KEPT_DEFAULTS: IconKey[] = ['format_underlined', 'strikeThrough', 'superscript', 'subscript'];

describe('editor icons', () => {
  it('every MDXEditor IconKey maps to an @conloca/ui icon except the four kept defaults', () => {
    const keys = Object.keys(EDITOR_ICONS).filter((key): key is IconKey => key in defaultSvgIcons);
    expect(keys).toHaveLength(Object.keys(defaultSvgIcons).length);
    expect(keys.filter((key) => EDITOR_ICONS[key] === null).toSorted()).toEqual(KEPT_DEFAULTS.toSorted());
    for (const key of keys) {
      const Icon = EDITOR_ICONS[key];
      const drawn = iconComponentFor(key);
      if (Icon === null) expect(drawn).toBe(defaultSvgIcons[key]);
      else {
        expect(isValidElement(drawn) && drawn.type).toBe(Icon);
        expect(renderToStaticMarkup(drawn)).not.toBe(renderToStaticMarkup(defaultSvgIcons[key]));
      }
    }
    expect(renderToStaticMarkup(iconComponentFor('format_bold'))).toBe(
      renderToStaticMarkup(createElement(Bold01Icon, { size: 24 })),
    );
  });
});
