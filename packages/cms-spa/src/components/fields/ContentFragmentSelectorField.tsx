import { useLocalizedContent } from '@conloca/content-api-client';
import { Combobox } from '@conloca/ui';
import { useMemo, useState } from 'react';
import { CreateFragmentDialog } from '../editor/CreateFragmentDialog.js';
import { isMdxFragment } from '../editor/fragment-save-lifetime.js';
import { Button } from '../ui/index.js';
import { MDXEditField } from './MDXEditField.js';

export interface ContentFragmentOption {
  value: string;
  label: string;
  description?: string;
  category?: string;
}

interface ContentFragmentSelectorFieldProps {
  value: string;
  onChange: (value: string) => void;
  options: ContentFragmentOption[];
  locale: string;
}

const RECENTLY_USED_KEY = 'conloca:recently-used-fragments';
const MAX_RECENT = 5;

function getRecentlyUsed(): string[] {
  try {
    const stored = localStorage.getItem(RECENTLY_USED_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

function addToRecentlyUsed(fragmentId: string) {
  if (!fragmentId) return;
  try {
    const recent = getRecentlyUsed().filter((id) => id !== fragmentId);
    recent.unshift(fragmentId);
    localStorage.setItem(RECENTLY_USED_KEY, JSON.stringify(recent.slice(0, MAX_RECENT)));
  } catch {
    // localStorage unavailable
  }
}

/** Recently used first, then the rest under their category; the Combobox lists each group where it first appears. */
function groupedOptions(options: ContentFragmentOption[]) {
  const recentIds = getRecentlyUsed();
  const recent = recentIds.flatMap((id) => options.filter((option) => option.value === id));
  const rest = options.filter((option) => !recentIds.includes(option.value));
  return [...recent, ...rest].map(({ value, label, description, category }) => ({
    value,
    label,
    description,
    group: recentIds.includes(value) ? 'Recently used' : category || 'Uncategorized',
    // Listed under Recently used, a fragment is still found by its category.
    keywords: category,
  }));
}

export function ContentFragmentSelectorField({ value, onChange, options, locale }: ContentFragmentSelectorFieldProps) {
  const { data: entry } = useLocalizedContent(value, locale);
  const selectedOption = options.find((option) => option.value === value);
  // Stable between renders: a new list mid-search would make the field rewrite the typed text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a pick (a new value) reorders Recently used.
  const listed = useMemo(() => groupedOptions(options), [options, value]);

  const [showCreateDialog, setShowCreateDialog] = useState(false);

  // CreateFragmentDialog already calls `createContent` server-side with the
  // template-rendered MDX. We just need to wire the new fragment id into the
  // Puck field so the page references it; the user can customize the body
  // via the "Open fragment editor" button from MDXEditField if they want to.
  const handleFragmentCreated = ({ id: newId }: { id: string }) => {
    addToRecentlyUsed(newId);
    onChange(newId);
    setShowCreateDialog(false);
  };

  const handleSelectFragment = (fragmentId: string) => {
    addToRecentlyUsed(fragmentId);
    onChange(fragmentId);
  };

  return (
    <div className="space-y-3">
      <div>
        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-grey-04 dark:text-grey-07">
          Reusable Content Fragment
        </span>
        <Combobox
          options={listed}
          value={value || null}
          onValueChange={(next) => handleSelectFragment(next ?? '')}
          placeholder="Search fragments..."
          aria-label="Reusable Content Fragment"
          emptyText="No fragments match"
        />
      </div>

      {selectedOption?.description ? (
        <p className="text-xs leading-relaxed text-grey-04 dark:text-grey-07">{selectedOption.description}</p>
      ) : null}

      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={() => setShowCreateDialog(true)}>
          Create New Fragment
        </Button>
        {value ? (
          <Button variant="ghost" size="sm" onClick={() => onChange('')}>
            Clear selection
          </Button>
        ) : null}
      </div>

      {isMdxFragment(entry, value, locale) && <MDXEditField entry={entry} />}

      <CreateFragmentDialog
        isOpen={showCreateDialog}
        locale={locale}
        onClose={() => setShowCreateDialog(false)}
        onCreated={handleFragmentCreated}
      />
    </div>
  );
}
