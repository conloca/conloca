import { FolderIcon, Tree, TreeItem } from '@conloca/ui';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import '../../main.css';

/** Root > blog (open) > 2024, and docs (closed) > guides: the shape of the media folder tree. */
function Folders() {
  const [selected, setSelected] = useState('/');
  const [open, setOpen] = useState(new Set(['/', '/blog']));
  const toggle = (path: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const item = (path: string, label: string, depth: number, hasChildren: boolean) => (
    <TreeItem
      key={path}
      depth={depth}
      icon={FolderIcon}
      label={label}
      expanded={hasChildren ? open.has(path) : undefined}
      onToggle={() => toggle(path)}
      selected={selected === path}
      onSelect={() => setSelected(path)}
      count={3}
    />
  );
  return (
    <div className="w-56 p-2 bg-panel">
      <Tree aria-label="Folders">
        {item('/', 'Root', 1, true)}
        {open.has('/') && (
          <>
            {item('/blog', 'blog', 2, true)}
            {open.has('/blog') && item('/blog/2024', '2024', 3, false)}
            {item('/docs', 'docs', 2, true)}
            {open.has('/docs') && item('/docs/guides', 'guides', 3, false)}
          </>
        )}
      </Tree>
    </div>
  );
}

const meta = { title: 'UI/Tree', render: () => <Folders /> } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * One tab stop; Down/Up walk the visible folders, Right opens a closed folder then enters it, Left closes an open one
 * then moves to its parent, Enter selects. The selected folder is `aria-selected` with the 2px primary marker.
 */
export const ArrowKeysWalkTheFolders: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const tree = canvas.getByRole('tree', { name: 'Folders' });
    // Each folder reads its name, then its count.
    const folder = (name: string) => within(tree).getByRole('treeitem', { name: `${name} 3` });
    await userEvent.tab();
    await expect(folder('Root')).toHaveFocus();
    await expect(folder('Root')).toHaveAttribute('aria-level', '1');
    await userEvent.keyboard('{ArrowDown}');
    await expect(folder('blog')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    await expect(folder('2024')).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}');
    await expect(folder('blog')).toHaveFocus();
    // Left closes the open folder, then moves to its parent.
    await userEvent.keyboard('{ArrowLeft}');
    await expect(folder('blog')).toHaveAttribute('aria-expanded', 'false');
    await expect(within(tree).queryByRole('treeitem', { name: '2024 3' })).toBeNull();
    await userEvent.keyboard('{ArrowLeft}');
    await expect(folder('Root')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    await expect(folder('docs')).toHaveFocus();
    // Right opens the closed folder, then enters it.
    await userEvent.keyboard('{ArrowRight}');
    await expect(folder('docs')).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{ArrowRight}');
    await expect(folder('guides')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    await expect(folder('guides')).toHaveAttribute('aria-selected', 'true');
    await expect(folder('Root')).toHaveAttribute('aria-selected', 'false');
    // The roving tab stop stays on the folder last focused.
    await expect(
      within(tree)
        .getAllByRole('treeitem')
        .filter((item) => item.tabIndex === 0),
    ).toEqual([folder('guides')]);
    const marker = getComputedStyle(folder('guides'), '::before');
    await waitFor(() => expect(marker.width).toBe('2px'));
    const probe = document.createElement('span');
    probe.className = 'bg-primary';
    canvasElement.append(probe);
    await expect(marker.backgroundColor).toBe(getComputedStyle(probe).backgroundColor);
    probe.remove();
    await expect(getComputedStyle(folder('Root'), '::before').content).toBe('none');
  },
};
