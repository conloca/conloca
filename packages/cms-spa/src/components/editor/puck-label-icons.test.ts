import { describe, expect, it } from 'bun:test';
import {
  CheckCircle01Icon,
  ChevronDownIcon,
  DotpointsIcon,
  Link01Icon,
  SortVerticalIcon,
  Type01Icon,
} from '@conloca/ui';
import type { AppState, Config } from '@puckeditor/core';
import { createElement, type ReactElement } from 'react';
import { withConlocaLabelIcons } from './puck-label-icons.js';
import { ConlocaRichTextInlineMenu, ConlocaRichTextMenu } from './puck-richtext-menu.js';

const iconOf = (field: { labelIcon?: ReactElement } | undefined) => field?.labelIcon?.type;

const ownMenu = () => createElement('div', null, 'own');

/** A field's rich-text menus; Puck's field union includes custom types, so `type` alone does not narrow it. */
function menusOf(field: unknown): unknown[] {
  if (typeof field !== 'object' || !field || !('renderMenu' in field) || !('renderInlineMenu' in field)) return [];
  return [field.renderMenu, field.renderInlineMenu];
}

describe('withConlocaLabelIcons', () => {
  it("field labels get @conloca/ui icons and keep a site's own", () => {
    const own = createElement('span', null, 'own');
    const config: Config = {
      root: { fields: { title: { type: 'text' } } },
      components: {
        Card: {
          fields: {
            body: { type: 'textarea' },
            count: { type: 'number' },
            link: { type: 'external', fetchList: async () => [] },
            size: { type: 'radio', options: [] },
            tone: { type: 'select', options: [] },
            mine: { type: 'text', labelIcon: own },
            items: { type: 'array', arrayFields: { label: { type: 'text' } } },
            meta: { type: 'object', objectFields: { rank: { type: 'number' } } },
          },
          render: () => createElement('div'),
        },
      },
    };
    const wrapped = withConlocaLabelIcons(config);
    const card = wrapped.components.Card.fields ?? {};
    expect(iconOf(wrapped.root?.fields?.title)).toBe(Type01Icon);
    expect(iconOf(card.body)).toBe(Type01Icon);
    expect(iconOf(card.count)).toBe(SortVerticalIcon);
    expect(iconOf(card.link)).toBe(Link01Icon);
    expect(iconOf(card.size)).toBe(CheckCircle01Icon);
    expect(iconOf(card.tone)).toBe(ChevronDownIcon);
    expect(card.mine?.labelIcon).toBe(own);
    expect(iconOf(card.items)).toBe(DotpointsIcon);
    const { items, meta } = card;
    if (items?.type !== 'array' || meta?.type !== 'object') throw new Error('items and meta lost their field types');
    expect(iconOf(items.arrayFields.label)).toBe(Type01Icon);
    expect(iconOf(meta.objectFields.rank)).toBe(SortVerticalIcon);
    expect(config.components.Card.fields?.body?.labelIcon).toBeUndefined();
  });

  it('fields returned by resolveFields get label icons', async () => {
    const config: Config = {
      components: {
        Card: {
          fields: { body: { type: 'textarea' } },
          resolveFields: (_data, { fields }) => ({ ...fields, extra: { type: 'number' } }),
          render: () => createElement('div'),
        },
      },
    };
    const resolveFields = withConlocaLabelIcons(config).components.Card.resolveFields;
    const staticFields = config.components.Card.fields ?? {};
    const appState: AppState = {
      data: { root: { props: {} }, content: [] },
      ui: {
        leftSideBarVisible: true,
        rightSideBarVisible: true,
        itemSelector: null,
        arrayState: {},
        previewMode: 'edit',
        componentList: {},
        isDragging: false,
        viewports: { current: { width: '100%', height: 'auto' }, controlsVisible: true, options: [] },
        field: {},
        plugin: { current: null },
      },
    };
    const fields = await resolveFields?.(
      { props: { id: 'x' } },
      {
        changed: {},
        fields: staticFields,
        lastFields: staticFields,
        lastData: null,
        metadata: {},
        appState,
        parent: null,
      },
    );
    expect(iconOf(fields?.body)).toBe(Type01Icon);
    expect(iconOf(fields?.extra)).toBe(SortVerticalIcon);
  });

  it("richtext menus get Conloca controls and keep a site's own", () => {
    const config: Config = {
      root: { fields: { intro: { type: 'richtext' } } },
      components: {
        Card: {
          fields: {
            body: { type: 'richtext', renderMenu: ownMenu },
            items: { type: 'array', arrayFields: { text: { type: 'richtext' } } },
          },
          render: () => createElement('div'),
        },
      },
    };
    const wrapped = withConlocaLabelIcons(config);
    const card = wrapped.components.Card.fields ?? {};
    const intro = wrapped.root?.fields?.intro;
    const items = card.items;
    const nested = items?.type === 'array' ? items.arrayFields.text : undefined;
    const body = card.body;
    for (const field of [intro, nested]) {
      expect(menusOf(field)).toEqual([ConlocaRichTextMenu, ConlocaRichTextInlineMenu]);
    }
    const [bodyMenu, bodyInline] = menusOf(body);
    expect(bodyMenu).toBe(ownMenu);
    expect(bodyInline).toBe(ConlocaRichTextInlineMenu);
  });

  it('a richtext field with options keeps the same menus each time it is wrapped', () => {
    const options = { textAlign: false } as const;
    const config: Config = {
      components: { Card: { fields: { body: { type: 'richtext', options } }, render: () => createElement('div') } },
    };
    const [firstMenu, firstInline] = menusOf(withConlocaLabelIcons(config).components.Card.fields?.body);
    const [secondMenu, secondInline] = menusOf(withConlocaLabelIcons(config).components.Card.fields?.body);
    expect(firstMenu).toBeFunction();
    expect(firstMenu).not.toBe(ConlocaRichTextMenu);
    expect(firstMenu).toBe(secondMenu);
    expect(firstInline).toBe(secondInline);
  });

  it("Puck's default root title field gets the icon when the site sets no root fields", () => {
    const bare = withConlocaLabelIcons({ components: {} });
    expect(Object.keys(bare.root?.fields ?? {})).toEqual(['title']);
    expect(iconOf(bare.root?.fields?.title)).toBe(Type01Icon);
    const rendered = withConlocaLabelIcons({ root: { render: () => createElement('div') }, components: {} });
    expect(iconOf(rendered.root?.fields?.title)).toBe(Type01Icon);
  });
});
