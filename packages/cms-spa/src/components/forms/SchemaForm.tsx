import { isImageFieldName, isLongTextFieldName } from '@conloca/content-api/data-entry-naming';
import { type ReactNode, useId } from 'react';
import { type HostSchema, isHostSchema } from '../../host-schema.js';
import { trackDraft } from '../../selected-block.js';
import { fromDatetimeLocalValue, toDatetimeLocalValue } from '../../utils/pageMetadata.js';
import {
  type FieldInfo,
  type FormFields,
  fieldsOfHostSchema,
  formatEnumLabel,
  formatFieldLabel,
  isReadOnlyField,
  readOnlySummary,
} from '../../utils/schema-fields.js';
import { ChipField } from '../fields/ChipField.js';
import { ImageFieldRender } from '../fields/ImageField.js';
import { Checkbox, Input, Select, Textarea } from '../ui/index.js';

interface SchemaFormProps {
  /**
   * A host-declared schema, rendered from its generated JSON Schema metadata.
   * This is the dynamic path: a site's `pageSchemas`/`dataSchemas` entry exists
   * only at runtime, so its field shape is read off the metadata it carries.
   */
  schema?: HostSchema | null;
  /**
   * An already-resolved field record — how the CMS's own metadata sections are
   * declared now that they are no longer schema objects (`content-form-fields`).
   * Takes precedence over `schema` when both are given.
   */
  fields?: FormFields | null;
  values: Record<string, unknown>;
  onChange: (values: SchemaFormProps['values']) => void;
  /** Why a field's value is refused, by field name; the message shows under that field. */
  fieldErrors?: Record<string, string>;
  /** What shows under a field, after its error, by field name. */
  fieldNotes?: Record<string, ReactNode>;
  className?: string;
  /** The id of a note about every date field here; their controls name it in `aria-describedby`. */
  datesDescribedBy?: string;
}

/**
 * Why a schema that is not a generated host schema (a stale site bundle) gets no form, in words for whoever edits the
 * content: a data collection's fields or a page's settings.
 */
export function OutdatedSchemaNotice() {
  return (
    <div
      role="alert"
      data-testid="schema-form-outdated-schema"
      className="text-center py-8 text-grey-04 dark:text-grey-07"
    >
      <p className="mb-2 font-medium text-grey-01 dark:text-grey-12">This form cannot be shown.</p>
      <p>The site's code needs an update before these fields can be edited here.</p>
    </div>
  );
}

/**
 * Renders a form from a host schema or a field record.
 * Fields are rendered automatically based on their {@link FieldInfo}.
 */
export function SchemaForm({
  schema,
  fields,
  values,
  onChange,
  fieldErrors,
  fieldNotes,
  className,
  datesDescribedBy,
}: SchemaFormProps) {
  const formId = useId();
  const handleFieldChange = (field: string, value: unknown) => {
    onChange({ ...values, [field]: value });
  };

  if (!fields && schema && !isHostSchema(schema)) return <OutdatedSchemaNotice />;

  const resolvedFields = fields ?? (schema ? fieldsOfHostSchema(schema) : null);

  if (!resolvedFields) {
    return (
      <div className="text-center py-8 text-grey-04 dark:text-grey-07">
        <p>No schema defined.</p>
      </div>
    );
  }

  return (
    <div className={className}>
      <div className="space-y-6">
        {Object.entries(resolvedFields).map(([fieldName, fieldInfo], index) => {
          const error = fieldErrors?.[fieldName];
          const errorId = `${formId}-error-${index}`;
          return (
            // Names the field, so a dialog can open at it (see PageMetadataDialog's focusField).
            <div key={fieldName} data-field-name={fieldName}>
              <SchemaField
                name={fieldName}
                fieldInfo={fieldInfo}
                value={values[fieldName]}
                onChange={(value) => handleFieldChange(fieldName, value)}
                errorId={error === undefined ? undefined : errorId}
                datesDescribedBy={datesDescribedBy}
              />
              {error !== undefined && (
                <p id={errorId} className="mt-1 text-sm text-danger">
                  {error}
                </p>
              )}
              {fieldNotes?.[fieldName]}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface SchemaFieldProps {
  name: string;
  fieldInfo: FieldInfo;
  value: unknown;
  onChange: (value: unknown) => void;
  /** The id of the message saying why the value is refused, while it is. */
  errorId?: string;
  datesDescribedBy?: string;
}

function SchemaField({ name, fieldInfo, value, onChange, errorId, datesDescribedBy }: SchemaFieldProps) {
  const label = formatFieldLabel(name);
  const inputId = useId();
  const description = fieldInfo.description;
  const required = !fieldInfo.isOptional;
  const invalid = errorId === undefined ? {} : { 'aria-invalid': true, 'aria-describedby': errorId };

  // A group of fields, or a list of anything but text: shown to read and never changed, so saving keeps it as stored.
  if (isReadOnlyField(fieldInfo)) {
    return (
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
          {label}
          {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
        </label>
        <Input id={inputId} readOnly value={readOnlySummary(fieldInfo, value)} {...invalid} />
        {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
      </div>
    );
  }

  // Handle datetime fields
  if (fieldInfo.type === 'date' || fieldInfo.format === 'date-time') {
    return (
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
          {label}
          {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
        </label>
        <Input
          id={inputId}
          type="datetime-local"
          value={formatDateValue(value)}
          {...invalid}
          // After `invalid`: a refused date names both its error and the note about every date.
          aria-describedby={[errorId, datesDescribedBy].filter(Boolean).join(' ') || undefined}
          // The input's wall-clock digits carry no zone or seconds; a host's `Format<'date-time'>`
          // validator needs a full timestamp, so the value saved is the instant those digits name.
          onChange={(e) => onChange(fromDatetimeLocalValue(e.target.value)?.toISOString())}
        />
        {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
      </div>
    );
  }

  // Handle URL fields
  if (fieldInfo.format === 'url') {
    return (
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
          {label}
          {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
        </label>
        <Input
          id={inputId}
          type="url"
          value={(value as string) || ''}
          {...invalid}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
        {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
      </div>
    );
  }

  // Handle email fields
  if (fieldInfo.format === 'email') {
    return (
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
          {label}
          {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
        </label>
        <Input
          id={inputId}
          type="email"
          value={(value as string) || ''}
          {...invalid}
          onChange={(e) => onChange(e.target.value || undefined)}
        />
        {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
      </div>
    );
  }

  // Handle by type
  switch (fieldInfo.type) {
    case 'enum':
      return (
        <div>
          <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
            {label}
            {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
          </label>
          <Select
            id={inputId}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => onChange(e.target.value || undefined)}
            {...invalid}
          >
            {!required && <option value="">Select...</option>}
            {fieldInfo.enumValues?.map((enumValue) => (
              <option key={enumValue} value={enumValue}>
                {formatEnumLabel(enumValue)}
              </option>
            ))}
          </Select>
          {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
        </div>
      );

    case 'number':
      return (
        <div>
          <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
            {label}
            {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
          </label>
          <Input
            id={inputId}
            type="number"
            value={(value as number) ?? ''}
            {...invalid}
            onChange={(e) => onChange(e.target.value ? Number(e.target.value) : undefined)}
          />
          {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
        </div>
      );

    case 'boolean':
      return (
        <div>
          <Checkbox
            checked={Boolean(value)}
            onChange={(e) => onChange(e.target.checked)}
            {...invalid}
            label={
              <span className="font-medium">
                {label}
                {required && <span className="ml-1 text-danger">*</span>}
              </span>
            }
          />
          {description && <p className="mt-1 ml-6 text-sm text-muted">{description}</p>}
        </div>
      );

    case 'array':
      return (
        <div>
          <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
            {label}
            {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
          </label>
          <ChipField
            id={inputId}
            placeholder="Type and press Enter to add"
            trackDraft={trackDraft}
            values={Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []}
            onValuesChange={(newValue) => onChange(newValue)}
            {...invalid}
          />
          {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
        </div>
      );

    default: {
      if (isImageFieldName(name)) {
        return (
          <div>
            <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
              {label}
              {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
            </label>
            <ImageFieldRender
              inputId={inputId}
              value={(value as string) || ''}
              onChange={(newValue) => onChange(newValue || undefined)}
              {...invalid}
            />
            {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
          </div>
        );
      }

      // Long text (a description, a bio) gets a textarea; either control counts against a length limit.
      // A number shows as typed (a `string | number` field), so a stored 5 is not shown blank and overwritten.
      const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
      return (
        <div>
          <label htmlFor={inputId} className="block text-sm font-medium mb-1 text-grey-01 dark:text-grey-12">
            {label}
            {required && <span className="text-red-04 dark:text-red-08 ml-1">*</span>}
          </label>
          {isLongTextFieldName(name) ? (
            <Textarea
              id={inputId}
              value={text}
              onChange={(e) => onChange(e.target.value || undefined)}
              rows={3}
              {...invalid}
            />
          ) : (
            <Input
              id={inputId}
              type="text"
              value={text}
              onChange={(e) => onChange(e.target.value || undefined)}
              {...invalid}
            />
          )}
          {description && <p className="mt-1 text-sm text-grey-04 dark:text-grey-07">{description}</p>}
          {fieldInfo.maxLength && (
            <p className="mt-1 text-xs text-grey-06 dark:text-grey-05">
              {text.length}/{fieldInfo.maxLength} characters
            </p>
          )}
        </div>
      );
    }
  }
}

function formatDateValue(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') {
    // Page settings already stores wall-clock digits. Leave them alone.
    if (value.includes('T') && !value.includes('Z')) return value;
    return toDatetimeLocalValue(new Date(value));
  }
  if (value instanceof Date) {
    return toDatetimeLocalValue(value);
  }
  return '';
}
