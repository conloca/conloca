/** A Word-style table with the weight on the cell, the paragraph or a run of text. */
export const WORD_TABLE = [
  '<table><tr><td>Weight</td><td>Reset</td><td>Control</td></tr>',
  '<tr><td style="font-weight:bold"><p><span>Whole</span></p></td><td><p>Plain</p></td>',
  '<td><p><span style="font-weight:bold">Inline</span></p></td></tr>',
  '<tr><td style="font-weight:bold"><p>First <span style="font-weight:normal"><span>plain</span></span> last</p></td>',
  '<td>Next</td><td style="font-weight:700">Direct</td></tr>',
  '<tr><td style="font-weight:700"><div><p>Start <span style="font-weight:400">plain</span> end</p></div></td>',
  '<td style="font-weight:bold"><p style="font-weight:normal">Plain <span style="font-weight:700">bold</span> again</p></td>',
  '<td>After</td></tr></table>',
].join('');

export const TABLE_MARKDOWN = `| Weight                   | Reset                | Control    |
| ------------------------ | -------------------- | ---------- |
| **Whole**                | Plain                | **Inline** |
| **First** plain **last** | Next                 | **Direct** |
| **Start** plain **end**  | Plain **bold** again | After      |`;

/** Read the marked text itself, not the weight the table paints on the header. */
export function tableRuns(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll('td:not([data-tool-cell]) [contenteditable="true"]'), (cell) =>
    Array.from(cell.querySelectorAll('[data-lexical-text]'), (run) =>
      run.closest('strong') ? `**${run.textContent}**` : run.textContent,
    ).join(''),
  );
}

export const TABLE_RUNS = [
  '**Whole**',
  'Plain',
  '**Inline**',
  '**First** plain **last**',
  'Next',
  '**Direct**',
  '**Start** plain **end**',
  'Plain **bold** again',
  'After',
];
