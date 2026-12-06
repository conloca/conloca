import { FolderDownloadIcon, Trash01Icon, X01Icon } from '@conloca/ui';
import { Button, FloatingBar, IconButton } from '../ui/index.js';

interface BulkActionBarProps {
  count: number;
  onDelete: () => void;
  onMove: () => void;
  onClear: () => void;
}

export function BulkActionBar({ count, onDelete, onMove, onClear }: BulkActionBarProps) {
  if (count === 0) return null;

  return (
    <FloatingBar aria-label="Selected assets" className="fixed top-24 left-1/2 -translate-x-1/2">
      <span className="text-sm leading-5 font-medium">{count} selected</span>

      <div className="w-px h-5 bg-line" />

      <Button variant="secondary" size="sm" onClick={onMove} className="flex items-center gap-2">
        <FolderDownloadIcon className="w-4 h-4" />
        Move
      </Button>

      <Button variant="danger" size="sm" onClick={onDelete} className="flex items-center gap-2">
        <Trash01Icon className="w-4 h-4" />
        Delete
      </Button>

      <IconButton icon={X01Icon} label="Clear selection" onClick={onClear} variant="ghost" />
    </FloatingBar>
  );
}
