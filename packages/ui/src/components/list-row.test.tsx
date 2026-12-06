import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Disclosure, EmptyState, List, ListRow, Table, TableBody, TableCell, TableRow } from '../index.js';

describe('ListRow', () => {
  it('is one link with href, one button with onClick, and static otherwise', () => {
    const link = renderToStaticMarkup(<ListRow title="Home" href="/pages/home" />);
    expect(link.match(/<a /g)).toHaveLength(1);
    expect(link).not.toContain('<button');
    const button = renderToStaticMarkup(<ListRow title="Home" onClick={() => {}} />);
    expect(button.match(/<button /g)).toHaveLength(1);
    const plain = renderToStaticMarkup(<ListRow title="Home" />);
    expect(plain).not.toContain('<a ');
    expect(plain).not.toContain('<button');
  });

  it('draws a chevron only on an interactive row without its own trailing action', () => {
    expect(renderToStaticMarkup(<ListRow title="Home" onClick={() => {}} />)).toContain('<svg');
    expect(renderToStaticMarkup(<ListRow title="Home" />)).not.toContain('<svg');
    expect(renderToStaticMarkup(<ListRow title="Home" onClick={() => {}} trailing="Open" />)).not.toContain('<svg');
  });

  it('divides rows with a line, never a box', () => {
    const list = renderToStaticMarkup(
      <List aria-label="Pages">
        <ListRow title="Home" />
      </List>,
    );
    expect(list).toContain('[&amp;&gt;li+li]:border-line');
    expect(list).not.toContain('rounded-md border');
  });
});

describe('EmptyState', () => {
  it('shows the eyebrow in the danger colour for errors and no icon', () => {
    const markup = renderToStaticMarkup(<EmptyState eyebrow="Error" tone="danger" title="This page didn't load" />);
    expect(markup).toContain('text-danger');
    expect(markup).toContain('<h2');
    expect(markup).not.toContain('<svg');
  });
});

describe('Disclosure', () => {
  it('is a native details, closed unless asked', () => {
    expect(renderToStaticMarkup(<Disclosure summary="More">body</Disclosure>)).toMatch(/^<details(?![^>]*open)/);
    expect(
      renderToStaticMarkup(
        <Disclosure summary="More" defaultOpen>
          body
        </Disclosure>,
      ),
    ).toContain('open=""');
  });
});

describe('Table', () => {
  it('collapses borders so each row draws its 1px line', () => {
    const markup = renderToStaticMarkup(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>a</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(markup).toContain('border-collapse');
    expect(markup).toContain('border-b border-line');
  });
});
