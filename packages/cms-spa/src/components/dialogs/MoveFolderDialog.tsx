import { FolderIcon, Skeleton, SkeletonGroup, Tree, TreeItem } from '@conloca/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { type FolderTreeNode, useFolderTree } from '../../hooks/index.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import * as Dialog from '../dialog.js';
import { Banner, Button } from '../ui/index.js';

interface MoveFolderDialogProps {
  isOpen: boolean;
  assetCount: number;
  currentFolder: string;
  /** Rejects with the reason the move was refused; the dialog shows it. */
  onMove: (targetFolder: string) => Promise<void>;
  onCancel: () => void;
  isMoving?: boolean;
  /** Shown above the folder list, e.g. the pages that link what is about to move. */
  children?: ReactNode;
  /** Holds the Move button until the caller is ready, e.g. until those pages are known. */
  confirmDisabled?: boolean;
}

interface FolderOptionProps {
  node: FolderTreeNode;
  depth: number;
  selectedFolder: string | null;
  currentFolder: string;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}

function FolderOption({
  node,
  depth,
  selectedFolder,
  currentFolder,
  collapsed,
  onToggle,
  onSelect,
}: FolderOptionProps) {
  const isSelected = node.path === selectedFolder;
  const isDisabled = node.path === currentFolder;
  const open = !collapsed.has(node.path);

  return (
    <>
      <TreeItem
        depth={depth}
        icon={FolderIcon}
        label={node.name}
        expanded={node.children.length > 0 ? open : undefined}
        onToggle={() => onToggle(node.path)}
        selected={isSelected}
        disabled={isDisabled}
        onSelect={() => onSelect(node.path)}
        count={isDisabled ? '(current)' : undefined}
      />

      {open &&
        node.children.map((child) => (
          <FolderOption
            key={child.path}
            node={child}
            depth={depth + 1}
            selectedFolder={selectedFolder}
            currentFolder={currentFolder}
            collapsed={collapsed}
            onToggle={onToggle}
            onSelect={onSelect}
          />
        ))}
    </>
  );
}

export function MoveFolderDialog({
  isOpen,
  assetCount,
  currentFolder,
  onMove,
  onCancel,
  isMoving = false,
  children,
  confirmDisabled = false,
}: MoveFolderDialogProps) {
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  // Folders start open; the reader closes the ones they don't need.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  // Bumped on open, close and every change of folder: a refusal that arrives
  // after one of those answers a move the dialog no longer shows, so it is dropped.
  const view = useRef(0);

  useEffect(() => {
    view.current++;
    if (isOpen) {
      setSelectedFolder(null);
      setCollapsed(new Set());
      setMoveError(null);
    }
  }, [isOpen]);

  const { data, isLoading } = useFolderTree();

  // Unwrap root node - we display "Root" separately, so show root's children directly
  const rawTree = data?.tree ?? [];
  const tree = rawTree.length === 1 && rawTree[0].path === '/' ? rawTree[0].children : rawTree;

  const selectFolder = (path: string) => {
    if (path === selectedFolder) return;
    view.current++;
    setSelectedFolder(path);
    setMoveError(null);
  };

  const handleMove = async () => {
    if (!selectedFolder) return;
    const attempt = ++view.current;
    setMoveError(null);
    try {
      await onMove(selectedFolder);
    } catch (error) {
      const fallback = assetCount === 1 ? 'Could not move the asset.' : 'Could not move the assets.';
      if (view.current === attempt) setMoveError(contentFailureMessage({ error }, fallback));
    }
  };

  const canMove = selectedFolder !== null && selectedFolder !== currentFolder && !confirmDisabled;

  return (
    // Closing while a move is out is allowed; its late refusal is not shown on the next open.
    <Dialog.Root open={isOpen} onOpenChange={(open) => open || onCancel()}>
      <Dialog.Content size="sm" data-testid="move-folder-dialog">
        <Dialog.Header title={`Move ${assetCount} asset${assetCount !== 1 ? 's' : ''}`} closeLabel="Cancel" />
        <Dialog.Body className="flex flex-col gap-4">
          {children}
          {/* Folder list: the dialog body scrolls it. */}
          <div>
            {isLoading ? (
              <SkeletonGroup label="Loading folders" className="flex flex-col gap-3 px-3 py-2">
                {[0, 1, 2].map((line) => (
                  <Skeleton key={line} />
                ))}
              </SkeletonGroup>
            ) : (
              <Tree aria-label="Folders">
                <TreeItem
                  depth={1}
                  icon={FolderIcon}
                  label="Root"
                  expanded={tree.length > 0 ? !collapsed.has('/') : undefined}
                  onToggle={() => toggle('/')}
                  selected={selectedFolder === '/'}
                  disabled={currentFolder === '/'}
                  onSelect={() => selectFolder('/')}
                  count={currentFolder === '/' ? '(current)' : undefined}
                />
                {!collapsed.has('/') &&
                  tree.map((node) => (
                    <FolderOption
                      key={node.path}
                      node={node}
                      depth={2}
                      selectedFolder={selectedFolder}
                      currentFolder={currentFolder}
                      collapsed={collapsed}
                      onToggle={toggle}
                      onSelect={selectFolder}
                    />
                  ))}
              </Tree>
            )}
            {!isLoading && tree.length === 0 && (
              <div className="text-sm text-muted text-center py-4">No folders available. Create a folder first.</div>
            )}
          </div>

          {moveError && (
            <Banner variant="danger" layout="inline" className="max-h-32 overflow-y-auto wrap-break-word">
              {moveError}
            </Banner>
          )}
        </Dialog.Body>

        <Dialog.Footer>
          <Button variant="ghost" onClick={onCancel} disabled={isMoving}>
            Cancel
          </Button>
          <Button variant="primary" onClick={handleMove} disabled={!canMove || isMoving}>
            {isMoving ? 'Moving...' : 'Move'}
          </Button>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
