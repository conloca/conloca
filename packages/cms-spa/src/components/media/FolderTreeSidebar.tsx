import {
  FolderIcon,
  FolderPlusIcon,
  IconButton,
  RefreshCwIcon,
  Skeleton,
  SkeletonGroup,
  Tree,
  TreeItem,
  X01Icon,
} from '@conloca/ui';
import { useState } from 'react';
import { type FolderTreeNode, useCreateFolder, useFolderTree } from '../../hooks/index.js';
import { CreateFolderDialog } from '../dialogs/CreateFolderDialog.js';

interface FolderTreeSidebarProps {
  currentFolder: string;
  onFolderSelect: (path: string) => void;
  /** For drag-and-drop: highlight target when dragging */
  dropTargetFolder?: string | null;
  /** Fill the container with names at every width (inside a sheet), instead of an icon rail on phones. */
  fill?: boolean;
  /** Inside a sheet: a close button in the header calls this. */
  onClose?: () => void;
}

/** The node's own files and every subfolder's, so a folder whose files are all in subfolders never reads 0. */
const totalCount = (node: FolderTreeNode): number =>
  node.children.reduce((sum, child) => sum + totalCount(child), node.assetCount);

interface FolderNodeProps {
  node: FolderTreeNode;
  depth: number;
  currentFolder: string;
  dropTargetFolder?: string | null;
  collapsed: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onFolderSelect: (path: string) => void;
}

function FolderNode({
  node,
  depth,
  currentFolder,
  dropTargetFolder,
  collapsed,
  onToggle,
  onFolderSelect,
}: FolderNodeProps) {
  const open = !collapsed.has(node.path);
  return (
    <>
      <TreeItem
        depth={depth}
        icon={FolderIcon}
        label={node.name}
        aria-label={`Folder: ${node.name}`}
        title={node.name}
        expanded={node.children.length > 0 ? open : undefined}
        onToggle={() => onToggle(node.path)}
        selected={node.path === currentFolder}
        onSelect={() => onFolderSelect(node.path)}
        count={totalCount(node)}
        dropTarget={node.path === dropTargetFolder}
      />
      {open &&
        node.children.map((child) => (
          <FolderNode
            key={child.path}
            node={child}
            depth={depth + 1}
            currentFolder={currentFolder}
            dropTargetFolder={dropTargetFolder}
            collapsed={collapsed}
            onToggle={onToggle}
            onFolderSelect={onFolderSelect}
          />
        ))}
    </>
  );
}

export function FolderTreeSidebar({
  currentFolder,
  onFolderSelect,
  dropTargetFolder,
  fill = false,
  onClose,
}: FolderTreeSidebarProps) {
  const [showCreateFolderDialog, setShowCreateFolderDialog] = useState(false);
  // Folders start open; the reader closes the ones they don't need.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const { data, isLoading, error, isPaused, refetch } = useFolderTree();
  // Offline before the first answer the tree waits paused: say so rather than show an empty Root. A failed refresh
  // keeps the folders already shown.
  const failed = !data && (Boolean(error) || isPaused);
  const createFolder = useCreateFolder();

  const toggle = (path: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  // Unwrap root node - we display "Root" separately, so show root's children directly
  const rawTree = data?.tree ?? [];
  const tree = rawTree.length === 1 && rawTree[0].path === '/' ? rawTree[0].children : rawTree;

  const handleCreateFolder = (name: string) => {
    // Create folder at root level
    const folderPath = `/${name}`;
    createFolder.mutate(folderPath, {
      onSuccess: () => {
        setShowCreateFolderDialog(false);
      },
    });
  };

  // Every count takes in the subfolders' files, so Root counts the whole library; a tree without a Root node sums
  // its top-level folders
  const rootAssetCount =
    rawTree.length === 1 && rawTree[0].path === '/'
      ? totalCount(rawTree[0])
      : tree.reduce((sum, node) => sum + totalCount(node), 0);
  const rootOpen = !collapsed.has('/');

  return (
    <div
      className={`${fill ? 'w-full' : 'w-14 sm:w-56 border-r'} flex-shrink-0 flex flex-col h-full min-h-0 border-line bg-panel`}
      data-testid="folder-tree-sidebar"
    >
      {/* Keep folders reachable on phones without spending almost half of
          the viewport on labels. Icons retain names through aria-label/title. */}
      <div
        className={`flex items-center border-b border-line py-3 ${fill ? 'justify-between px-4' : 'justify-center sm:justify-between px-2 sm:px-4'}`}
      >
        <h3 className={`${fill ? '' : 'hidden sm:block '}font-semibold text-foreground`}>Folders</h3>
        <span className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              // Resetting an in-flight mutation detaches its success callback, so a reopened
              // dialog would stay open with Create enabled after the folder was made.
              if (!createFolder.isPending) createFolder.reset();
              setShowCreateFolderDialog(true);
            }}
            className="p-1.5 rounded-md hover:bg-grey-11 dark:hover:bg-grey-03 transition-colors"
            title="New Folder"
          >
            <FolderPlusIcon className="w-4 h-4 text-grey-04 dark:text-grey-07" />
          </button>
          {onClose ? (
            <IconButton
              icon={X01Icon}
              label="Close folders"
              size="sm"
              tooltipSide="bottom"
              tooltipAlign="end"
              onClick={onClose}
            />
          ) : null}
        </span>
      </div>

      {/* Folder tree; the focus ring draws inside each row, so the scroll box never clips it. While it loads the scroll
          box itself is the busy container, and its status sits beside it, outside anything busy. */}
      {isLoading ? (
        <SkeletonGroup label="Loading folders" className="flex-1 min-h-0 p-2 overflow-y-auto">
          <div className="flex flex-col gap-3 px-3 py-2">
            {[0, 1, 2, 3].map((line) => (
              <Skeleton key={line} />
            ))}
          </div>
        </SkeletonGroup>
      ) : failed ? (
        <div className="flex-1 min-h-0 p-2 overflow-y-auto">
          <div className="flex flex-col items-center gap-2 px-3 py-2 text-center">
            <p className={`${fill ? '' : 'hidden sm:block '}text-sm text-muted`}>Failed to load folders</p>
            <IconButton
              icon={RefreshCwIcon}
              label="Try loading folders again"
              size="sm"
              variant="secondary"
              onClick={() => refetch()}
            />
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 p-2 overflow-y-auto">
          <Tree aria-label="Folders" iconOnlyBelowSm={!fill}>
            <TreeItem
              depth={1}
              icon={FolderIcon}
              label="Root"
              aria-label="Folder: Root"
              title="Root"
              expanded={tree.length > 0 ? rootOpen : undefined}
              onToggle={() => toggle('/')}
              selected={currentFolder === '/'}
              onSelect={() => onFolderSelect('/')}
              count={rootAssetCount}
              dropTarget={dropTargetFolder === '/'}
            />
            {rootOpen &&
              tree.map((node) => (
                <FolderNode
                  key={node.path}
                  node={node}
                  depth={2}
                  currentFolder={currentFolder}
                  dropTargetFolder={dropTargetFolder}
                  collapsed={collapsed}
                  onToggle={toggle}
                  onFolderSelect={onFolderSelect}
                />
              ))}
          </Tree>
          {tree.length === 0 && (
            <div className={`${fill ? '' : 'hidden sm:block '}text-sm text-muted px-3 py-2`}>No folders yet</div>
          )}
        </div>
      )}

      {/* Create Folder Dialog */}
      <CreateFolderDialog
        open={showCreateFolderDialog}
        isPending={createFolder.isPending}
        error={createFolder.error?.message}
        onClose={() => setShowCreateFolderDialog(false)}
        onCreate={handleCreateFolder}
      />
    </div>
  );
}
