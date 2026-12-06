import { Button, ConlocaSegmentedControl, SearchInput, Select } from '../ui/index.js';

export type FileTypeFilter = 'all' | 'images' | 'svg';
export type SortOption = 'date-newest' | 'date-oldest' | 'name-asc' | 'name-desc' | 'size-largest' | 'size-smallest';

interface MediaToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  fileType: FileTypeFilter;
  onFileTypeChange: (value: FileTypeFilter) => void;
  sort: SortOption;
  onSortChange: (value: SortOption) => void;
  /** Whether in multi-select mode */
  isSelectMode?: boolean;
  /** Called to enter select mode */
  onEnterSelectMode?: () => void;
  /** Called to exit select mode */
  onExitSelectMode?: () => void;
}

export function MediaToolbar({
  search,
  onSearchChange,
  fileType,
  onFileTypeChange,
  sort,
  onSortChange,
  isSelectMode,
  onEnterSelectMode,
  onExitSelectMode,
}: MediaToolbarProps) {
  return (
    <div className="flex items-center gap-3 flex-wrap">
      {/* Search input */}
      <SearchInput
        size="sm"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        onClear={() => onSearchChange('')}
        placeholder="Search files..."
        aria-label="Search files"
        className="flex-1 min-w-[150px]"
      />

      {/* File type filter */}
      <ConlocaSegmentedControl
        size="sm"
        aria-label="File type"
        value={fileType}
        onValueChange={(value) => {
          if (value === 'all' || value === 'images' || value === 'svg') onFileTypeChange(value);
        }}
        options={[
          { label: 'All types', value: 'all' },
          { label: 'Images', value: 'images' },
          { label: 'SVG', value: 'svg' },
        ]}
        className="shrink-0"
      />

      {/* Sort dropdown */}
      <Select
        size="sm"
        aria-label="Sort media"
        value={sort}
        onChange={(e) => onSortChange(e.target.value as SortOption)}
        className="w-auto shrink-0"
      >
        <option value="date-newest">Date (newest)</option>
        <option value="date-oldest">Date (oldest)</option>
        <option value="name-asc">Name (A-Z)</option>
        <option value="name-desc">Name (Z-A)</option>
        <option value="size-largest">Size (largest)</option>
        <option value="size-smallest">Size (smallest)</option>
      </Select>

      {/* Select mode toggle */}
      {isSelectMode ? (
        <Button variant="primary" size="sm" onClick={onExitSelectMode}>
          Done
        </Button>
      ) : (
        onEnterSelectMode && (
          <Button variant="secondary" size="sm" onClick={onEnterSelectMode}>
            Select
          </Button>
        )
      )}
    </div>
  );
}
