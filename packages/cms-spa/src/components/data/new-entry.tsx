import {
  dataEntryId,
  dataEntryStoredTitle,
  dataEntryTitle,
  RESERVED_DATA_ENTRY_IDS,
} from '@conloca/content-api/data-entry-naming';
import {
  APIClientError,
  type ContentManifest,
  type CreateResult,
  type DataCollectionEntry,
  ErrorCodes,
  getContentAPIClient,
  useCreateContent,
} from '@conloca/content-api-client';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type HostSchema, isHostSchema } from '../../host-schema.js';
import { useNewContentLocale } from '../../site-languages.js';
import { contentFailureMessage } from '../../utils/content-failure.js';
import { fieldsOfHostSchema } from '../../utils/schema-fields.js';
import { Button, Input } from '../ui/index.js';
import { titleFieldOf } from './data-columns.js';
import { type DataRow, groupDataRows } from './data-page-model.js';
import { jsonFields } from './PanelSheet.js';

/** Whether a create was refused because another entry has the name, as the result says it or the router throws it. */
const nameTaken = (refusal: { reason?: string } | APIClientError) =>
  refusal instanceof APIClientError
    ? refusal.code === ErrorCodes.NAME_TAKEN || refusal.code === ErrorCodes.ALREADY_EXISTS
    : refusal.reason === 'name_taken' || refusal.reason === 'already_exists';

/** Every name the collection's entries have in `items`, in any language; letter case is the naming rule's business. */
function namesIn(items: ContentManifest[], collection: string): string[] {
  return (groupDataRows(items).get(collection) ?? []).flatMap((row) =>
    Object.values(row.locales)
      .map((version) => version.name)
      .concat(row.name),
  );
}

/** The field Change opens, with the ID made from the name in it. */
function IdInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return <Input ref={input} aria-label="ID" value={value} onChange={(event) => onChange(event.target.value)} />;
}

/** What a panel needs to make a new entry: its title so far, how to create it, and the ID line. */
interface NewEntry {
  /** The title typed so far, trimmed; '' while there is none. */
  title: string;
  create: (data: DataCollectionEntry['data']) => Promise<{ id: string; etag?: string }>;
  /** Whether another ID than the one made from the name is typed. */
  idTyped: boolean;
  /** The ID line, under the title field, or under the first field when no field names the entry. */
  fieldNotes: Record<string, ReactNode>;
}

/**
 * A new entry of `collection` with the form's `values`: the ID its title gives (or the one typed after Change) and
 * the line that shows it, and Create, which writes the entry in `chosen` or the site's default, tries the next free
 * number once if someone took the ID meanwhile, and hands `onStored` the entry's row.
 */
export function useNewEntry({
  collection,
  schema,
  items,
  chosen,
  values,
  onStored,
}: {
  collection: string;
  schema: HostSchema | undefined;
  /** The data list the page loaded: the names its entries already have. */
  items: ContentManifest[];
  /** The language the page shows; none while it only guesses one. */
  chosen: string | undefined;
  values: DataCollectionEntry['data'];
  onStored: (row: DataRow) => void;
}): NewEntry {
  const createContent = useCreateContent();
  const newContentLocale = useNewContentLocale();
  const queryClient = useQueryClient();
  // The ID as the user typed it after Change; blank goes back to the one made from the name.
  const [typedId, setTypedId] = useState<string>();
  // The one made from the name, which Change starts from.
  const [madeId, setMadeId] = useState<string>();
  const changing = typedId !== undefined;
  const fields = isHostSchema(schema) ? Object.keys(fieldsOfHostSchema(schema)) : [];
  const titleField = isHostSchema(schema) ? titleFieldOf(schema) : undefined;
  /** The title `data` gives by the shared title rule, as an added version and the agents title it; '' for none. */
  const titleIn = (data: DataCollectionEntry['data']) => dataEntryTitle(jsonFields(data), { titleField }) ?? '';
  const title = titleIn(values);
  const taken = useMemo(() => namesIn(items, collection), [items, collection]);
  const source = typedId?.trim() || title;
  const { id, reason } = dataEntryId(source, taken);
  const base = id.replace(/-\d+$/, '');

  const create = async (data: DataCollectionEntry['data']) => {
    const locale = await newContentLocale(chosen);
    // With no title in its data, an entry is titled by its name, as the CLI and the agents title it.
    const titleOf = (name: string) => dataEntryStoredTitle(titleIn(data) || name);
    const attempt = (name: string) =>
      createContent
        .mutateAsync({
          kind: 'data',
          collection,
          type: 'json',
          name,
          meta: { title: titleOf(name) },
          locales: { [locale]: { meta: { title: titleOf(name) }, content: { data } } },
        })
        .catch((thrown: unknown): CreateResult => {
          if (thrown instanceof APIClientError && nameTaken(thrown)) return { success: false, reason: 'name_taken' };
          throw thrown;
        });
    let name = id;
    let result = await attempt(name);
    if (!result.success && nameTaken(result)) {
      // Someone created an entry with this ID since the list was read: the next number free now, once.
      const now = namesIn((await getContentAPIClient().getData(collection)).items, collection);
      name = dataEntryId(source, [...now, id]).id;
      result = await attempt(name);
    }
    if (!result.success || !result.id) {
      void queryClient.invalidateQueries({ queryKey: ['data'] });
      throw new Error(
        nameTaken(result)
          ? `${name} is taken too. Change the ID and try again.`
          : contentFailureMessage(result, 'Failed to create data entry'),
      );
    }
    const modified = new Date().toISOString();
    onStored({ id: result.id, collection, name, locales: { [locale]: { name, title: titleOf(name), modified } } });
    return { id: result.id, etag: result.etag };
  };

  const idLine = (
    <div className="mt-2 space-y-1 text-sm leading-5 text-muted">
      <p>
        ID: {id}
        {!changing && (
          <>
            {' · '}
            <Button
              variant="link"
              size="sm"
              onClick={() => {
                setMadeId(id);
                setTypedId(id);
              }}
            >
              Change
            </Button>
          </>
        )}
      </p>
      {changing && <IdInput value={typedId} onChange={setTypedId} />}
      {reason && (
        <p>
          {base} {RESERVED_DATA_ENTRY_IDS.includes(base) ? 'is a reserved name' : 'is taken'}; using {id}
        </p>
      )}
      <p>Your site's code uses this to find the entry. It can't be changed after you create it.</p>
    </div>
  );
  const under = titleField ?? fields[0];
  return { title, create, idTyped: typedId !== madeId, fieldNotes: under === undefined ? {} : { [under]: idLine } };
}
