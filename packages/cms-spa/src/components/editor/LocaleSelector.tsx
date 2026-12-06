import { ListSelect } from '@conloca/ui';

interface LocaleSelectorProps {
  currentLocale: string;
  disabled?: boolean;
  availableLocales: string[];
  missingLocales?: string[];
  onChange: (locale: string) => void;
}

export function LocaleSelector({
  currentLocale,
  disabled = false,
  availableLocales,
  missingLocales = [],
  onChange,
}: LocaleSelectorProps) {
  if (availableLocales.length <= 1) return null;

  return (
    <ListSelect
      aria-label="Locale"
      disabled={disabled}
      value={currentLocale}
      onValueChange={onChange}
      options={availableLocales.map((locale) => ({
        value: locale,
        label: locale,
        muted: missingLocales.includes(locale),
        testId: `locale-option-${locale}`,
      }))}
    />
  );
}
