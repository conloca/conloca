import {
  CodeFile01Icon,
  Database01Icon,
  DotsVerticalIcon,
  Edit01Icon,
  IconButton,
  LinkExternalIcon,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  Settings01Icon,
  Trash01Icon,
} from '@conloca/ui';
import cn from 'clsx';
import { getUIConfig } from '../../ui-config.js';

interface DataEntryCardProps {
  id: string;
  title: string;
  description?: string;
  collection: string;
  name?: string;
  locales: string[];
  onEditData: () => void;
  onEditProperties: () => void;
  onDelete: () => void;
}

/**
 * Generates a VSCode URI to open a data file.
 * Uses vscode:// protocol which works when VSCode is installed.
 */
function getEditorLink(projectRoot: string, collection: string, name: string, locale: string): string {
  const filePath = `${projectRoot}/content/data/${collection}/${name}.${locale}.json`;
  return `vscode://file${filePath}`;
}

/**
 * A data entry card's box; the loading grid draws its placeholders in the same box. A column, so the footer can sit on
 * the bottom of a card the grid row stretched to its tallest card.
 */
export const DATA_ENTRY_CARD_CLASS =
  'flex flex-col rounded-md border border-grey-09 bg-white p-4 dark:border-grey-03 dark:bg-grey-02';

export function DataEntryCard({
  id,
  title,
  description,
  collection,
  name,
  locales,
  onEditData,
  onEditProperties,
  onDelete,
}: DataEntryCardProps) {
  const config = getUIConfig();
  const firstLocale = locales[0] || 'en';
  const editorLink =
    config.projectRoot && name ? getEditorLink(config.projectRoot, collection, name, firstLocale) : null;

  return (
    <div className={cn(DATA_ENTRY_CARD_CLASS, 'transition-colors hover:border-grey-07')}>
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="flex min-w-0 items-center gap-2">
          <Database01Icon className="h-4 w-4 shrink-0 text-grey-04 dark:text-grey-07" />
          <h3 className="font-medium text-grey-01 dark:text-grey-12" data-testid={`data-title-${id}`}>
            {title}
          </h3>
        </div>
        <span className="shrink-0 px-2 py-1 text-xs bg-grey-11 dark:bg-grey-03 rounded-md">{collection}</span>
      </div>

      {description && (
        <p className="text-sm text-grey-04 dark:text-grey-07 mb-3 line-clamp-2" data-testid={`data-description-${id}`}>
          {description}
        </p>
      )}

      <div className="mt-auto flex items-center justify-between">
        <div className="flex gap-1">
          {locales.map((locale) => (
            <span
              key={locale}
              data-testid="locale-indicator"
              className="px-2 py-1 text-xs bg-grey-11 dark:bg-grey-03 rounded-md"
            >
              {locale}
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onEditData}
            className="p-1 hover:bg-grey-11 dark:hover:bg-grey-03 rounded-md transition-colors"
            title="Edit data"
          >
            <Edit01Icon className="h-4 w-4 text-foreground" />
          </button>
          <MenuRoot>
            <MenuTrigger
              render={<IconButton icon={DotsVerticalIcon} label="More actions" size="sm" tooltipAlign="end" />}
            />
            <MenuContent align="end">
              <MenuItem onClick={onEditData}>
                <CodeFile01Icon size={16} aria-hidden />
                Edit Data
              </MenuItem>
              <MenuItem onClick={onEditProperties}>
                <Settings01Icon size={16} aria-hidden />
                Properties
              </MenuItem>
              {editorLink && (
                <MenuItem render={<a href={editorLink} />}>
                  <LinkExternalIcon size={16} aria-hidden />
                  Open in Editor
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem danger onClick={onDelete}>
                <Trash01Icon size={16} aria-hidden />
                Delete
              </MenuItem>
            </MenuContent>
          </MenuRoot>
        </div>
      </div>
    </div>
  );
}
