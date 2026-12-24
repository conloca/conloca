import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { IconComponent } from '../src/icon-props.js';
import * as icons from '../src/icons/index.js';
import { componentName, renderIconModules } from './generate-icons.js';

const root = join(import.meta.dir, '..');
const iconsDir = join(root, 'icons');
const svgNames = readdirSync(iconsDir).filter((f) => f.endsWith('.svg'));

describe('componentName', () => {
  it('names components in PascalCase with an Icon suffix', () => {
    expect(componentName('x-01')).toBe('X01Icon');
    expect(componentName('flash-off-1')).toBe('FlashOff1Icon');
    expect(componentName('mark-github')).toBe('MarkGithubIcon');
  });
});

describe('generated icons', () => {
  it('paints #1C1917 with currentColor and keeps white clip rects', () => {
    const check = renderToStaticMarkup(createElement(icons.Check01Icon));
    expect(check).toContain('fill="currentColor"');
    expect(check).not.toContain('#1C1917');
    expect(renderToStaticMarkup(createElement(icons.Edit01Icon))).toContain('fill="white"');
  });

  it('hides icons from assistive tech unless told otherwise', () => {
    expect(renderToStaticMarkup(createElement(icons.Check01Icon))).toContain('aria-hidden="true"');
    const labelled = renderToStaticMarkup(
      createElement(icons.Check01Icon, { 'aria-hidden': false, 'aria-label': 'Done' }),
    );
    expect(labelled).toContain('aria-hidden="false"');
    expect(labelled).toContain('aria-label="Done"');
  });

  it('sizes both axes from size', () => {
    const markup = renderToStaticMarkup(createElement(icons.Check01Icon, { size: 16 }));
    expect(markup).toContain('width="16"');
    expect(markup).toContain('height="16"');
  });

  it('committed components match the generator output', async () => {
    const modules = await renderIconModules(iconsDir);
    expect(modules.size).toBe(svgNames.length + 1);
    // Content blockers refuse gpt.js, which stops every page that loads the unbundled package.
    expect(modules.has('gpt.tsx')).toBe(false);
    for (const [file, source] of modules) {
      expect(readFileSync(join(root, 'src', 'icons', file), 'utf8')).toBe(source);
    }
  });

  it('two copies of one icon never share an element id', () => {
    const exported = new Map<string, IconComponent>(Object.entries(icons));
    for (const file of svgNames.filter((f) => readFileSync(join(iconsDir, f), 'utf8').includes(' id="'))) {
      const Icon = exported.get(componentName(file.slice(0, -4)));
      if (!Icon) throw new Error(`${file} has no exported component`);
      const markup = renderToStaticMarkup(createElement('div', null, createElement(Icon), createElement(Icon)));
      const copies = markup.split('</svg>').slice(0, 2);
      const ids = copies.map((copy) => [...copy.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
      expect(new Set(ids.flat()).size).toBe(ids.flat().length);
      copies.forEach((copy, i) => {
        for (const [, ref] of copy.matchAll(/url\(#([^)]+)\)/g)) expect(ids[i]).toContain(ref);
      });
    }
  });
});

describe('raw icons', () => {
  it('raw SVGs stay as drawn', () => {
    const painted = svgNames.filter((f) => readFileSync(join(iconsDir, f), 'utf8').includes('currentColor'));
    expect(painted.toSorted()).toEqual(['conloca-wordmark.svg', 'mark-github.svg']);
  });
});
