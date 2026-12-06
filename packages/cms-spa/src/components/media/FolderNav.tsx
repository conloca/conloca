import { Breadcrumb } from '@conloca/ui';

interface FolderNavProps {
  currentFolder: string;
  onNavigate: (path: string) => void;
}

/** The folder path as a breadcrumb: "Root" (as the folder tree names it) first, each parent folder opens on click. */
export function FolderNav({ currentFolder, onNavigate }: FolderNavProps) {
  const segments = currentFolder.split('/').filter(Boolean);
  const crumbs = [
    { label: 'Root', onClick: () => onNavigate('/') },
    ...segments.map((segment, index) => ({
      label: segment,
      onClick: () => onNavigate(`/${segments.slice(0, index + 1).join('/')}`),
    })),
  ];
  const current = crumbs.pop();
  return <Breadcrumb items={crumbs} current={current?.label ?? 'Root'} />;
}
