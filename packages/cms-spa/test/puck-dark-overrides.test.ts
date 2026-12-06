import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The editor re-skins Puck by redefining Puck's own palette variables. If a Puck upgrade renames one, the override
// stops applying without any error and Puck's blue comes back.

const puckCss = readFileSync(Bun.resolveSync('@puckeditor/core/no-external.css', import.meta.dir), 'utf8');
const mainCss = readFileSync(join(import.meta.dir, '../src/main.css'), 'utf8');
const blocks = [...mainCss.matchAll(/^(:root|\.dark) \{([^}]*)\}/gm)];
const overridden = (selector: string) =>
  blocks
    .filter((block) => block[1] === selector)
    .flatMap((block) => [...block[2].matchAll(/^\s*(--puck-color-[\w-]+):/gm)].map((m) => m[1]));

describe("the editor's re-skin of Puck", () => {
  test.each([':root', '.dark'])(
    '%s redefines every grey and azure slot under a name Puck still defines',
    (selector) => {
      const names = overridden(selector);
      for (const hue of ['grey', 'azure']) {
        for (let slot = 1; slot <= 12; slot += 1) {
          expect(names).toContain(`--puck-color-${hue}-${String(slot).padStart(2, '0')}`);
        }
      }
      for (const name of names) expect(puckCss).toContain(`${name}:`);
    },
  );

  // Dark mode once re-pointed Puck's blue text one variable at a time; the palette now carries it.
  test.each([
    ['--puck-color-interactive', '--puck-color-azure-04'],
    ['--puck-color-interactive-hover', '--puck-color-azure-03'],
    ['--puck-color-interactive-active', '--puck-color-azure-02'],
  ])("Puck's %s still reads the re-skinned %s", (name, slot) => {
    expect(puckCss).toContain(`${name}: var(${slot})`);
  });
});
