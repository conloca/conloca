import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('./components/', import.meta.url);
// The `conloca-*` components draw the website's own design, which sizes its text in px.
const files = readdirSync(dir).filter((name) => /^(?!conloca-).*(?<!\.test|\.stories)\.tsx$/.test(name));
const controls = ['button', 'input', 'select', 'textarea', 'combobox', 'field', 'chip-input'];

/** Each `file: class` in the kit that matches `pattern`. */
function find(names: string[], pattern: RegExp) {
  return names.flatMap((name) =>
    [...readFileSync(new URL(name, dir), 'utf8').matchAll(pattern)].map((match) => `${name}: ${match[0]}`),
  );
}

describe('kit components', () => {
  it('size text and controls in rem, so they follow the text size the user picked', () => {
    expect(files).toContain('button.tsx');
    expect(find(files, /\b(text|leading)-\[[\d.]+px\]/g)).toEqual([]);
    expect(
      find(
        controls.map((name) => `${name}.tsx`),
        /\b(min-)?h-\[[\d.]+px\]/g,
      ),
    ).toEqual([]);
  });
});
