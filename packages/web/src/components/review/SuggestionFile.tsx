import { useState } from 'react';
import { useSaveSuggestions } from '../../api/review.js';
import { downloadText } from '../../lib/download.js';
import type { MerchantToCategorize } from '../../lib/review-suggestions.js';
import { merchantsCsv, parseSuggestionFile } from '../../lib/suggestion-file.js';
import { countLabel } from '../../lib/utils.js';
import { Button, buttonClassName } from '../ui/button.js';

/** Fill in categories outside the app: download the merchants, load them back as suggestions. */
export function SuggestionFile({
  merchants,
  loadedCount,
}: {
  merchants: readonly MerchantToCategorize[];
  loadedCount: number;
}) {
  const save = useSaveSuggestions();
  const [message, setMessage] = useState('');
  const load = async (file: File) => {
    setMessage('');
    try {
      const result = await save.mutateAsync(parseSuggestionFile(await file.text()));
      if ('added' in result)
        setMessage(
          `${countLabel(result.added, 'suggestion')} loaded.${
            result.unknown
              ? ` ${result.unknown} were skipped: no such merchant needs a category.`
              : ''
          }`,
        );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'The file could not be loaded.');
    }
  };
  return (
    <details className="mb-4 text-sm">
      <summary className="cursor-pointer font-medium">Fill in categories from a file</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs leading-5 text-muted-foreground">
          Download this list as CSV, fill in its Category column in a spreadsheet, and load it. The
          categories appear below as suggestions; nothing is categorized until you save.
          {loadedCount > 0 && ` ${countLabel(loadedCount, 'loaded suggestion')} still waiting.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              downloadText(merchantsCsv(merchants), 'merchants-to-categorize.csv', 'text/csv')
            }
          >
            Download list
          </Button>
          <label
            className={buttonClassName({
              size: 'sm',
              variant: 'outline',
              className: 'cursor-pointer focus-within:ring-2 focus-within:ring-ring',
            })}
          >
            {save.isPending ? 'Loading…' : 'Load suggestions…'}
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              disabled={save.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void load(file);
              }}
            />
          </label>
          {loadedCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={save.isPending}
              onClick={() =>
                save.mutate(null, { onSuccess: () => setMessage('Loaded suggestions dropped.') })
              }
            >
              Drop loaded suggestions
            </Button>
          )}
        </div>
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}
