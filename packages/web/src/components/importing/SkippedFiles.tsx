import { useState } from 'react';
import { useIncludeSkippedFile, useSkippedFiles } from '../../api/hooks.js';
import type { SkippedFile } from '../../api/imports.js';
import { countLabel, formatCurrency, formatDate } from '../../lib/utils.js';
import { Button } from '../ui/button.js';
import { Notice } from '../ui/notice.js';

function NewRows({ file }: { file: SkippedFile }) {
  if (!file.newRows)
    return (
      <>
        No new transactions, but it adds details such as cardholder, merchant, or phone to{' '}
        {countLabel(file.detailRows, 'transaction')} you already have.
      </>
    );
  const sums = [
    file.charges > 0 && `${formatCurrency(file.charges)} of charges`,
    file.credits > 0 && `${formatCurrency(file.credits)} of payments and credits`,
  ].filter(Boolean);
  return (
    <>
      {countLabel(file.newRows, 'transaction')} you don’t have, {formatDate(file.from!)} to{' '}
      {formatDate(file.to!)}: {sums.join(' and ')}.
      {file.rows > file.newRows &&
        ` The other ${(file.rows - file.newRows).toLocaleString()} rows are already imported and won’t count twice.`}
    </>
  );
}

/**
 * Files in the statement folders that rebuilds skip because their name doesn't
 * say what they are. Each is read to see what it would add, and can be
 * imported as it is. With `onlyNew`, says nothing unless one has new rows.
 */
export function SkippedFiles({ onlyNew = false }: { onlyNew?: boolean }) {
  const skipped = useSkippedFiles();
  const include = useIncludeSkippedFile();
  const [done, setDone] = useState<{ path: string; added: number; details: number } | null>(null);
  const files = skipped.data ?? [];
  const useful = files.filter((file) => file.newRows > 0 || (!onlyNew && file.detailRows > 0));
  const others = files.filter((file) => !file.newRows && !file.detailRows);
  const anyNew = useful.some((file) => file.newRows > 0);
  const failed = include.data && !include.data.rebuild.committed ? include.data.rebuild : null;

  return (
    <div className="space-y-3 empty:hidden">
      {done && (
        <Notice
          tone="success"
          title={
            done.added
              ? `${countLabel(done.added, 'transaction')} imported`
              : `Details added to ${countLabel(done.details, 'transaction')}`
          }
        >
          From {done.path}. The file itself wasn’t changed; its name is now in the account’s list of
          files to import.
        </Notice>
      )}
      {(include.error || failed) && (
        <Notice tone="error" title="The file was not imported">
          {include.error
            ? include.error.message
            : failed!.failedFiles.map((file) => `${file.path}: ${file.error}`).join(' ')}{' '}
          Nothing was changed.
        </Notice>
      )}
      {useful.length > 0 && (
        <Notice
          tone={anyNew ? 'warning' : 'info'}
          title={`${countLabel(useful.length, 'stored file')} ${useful.length === 1 ? 'has' : 'have'} ${anyNew ? 'transactions or details' : 'details'} you haven’t imported`}
        >
          <p>
            Rebuilds skip {useful.length === 1 ? 'it' : 'them'} because of the unusual file type.
            Importing doesn’t change or rename a file.
          </p>
          <ul className="mt-2 space-y-3" aria-label="Skipped files worth importing">
            {useful.map((file) => (
              <li key={file.path} className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 basis-80">
                  <span className="break-all font-medium">{file.path}</span>
                  <span className="block text-xs leading-5">
                    <NewRows file={file} />
                  </span>
                </div>
                <Button
                  size="sm"
                  disabled={include.isPending}
                  aria-label={`Import ${file.path}`}
                  onClick={() => {
                    setDone(null);
                    include.mutate(file.path, {
                      onSuccess: ({ rebuild }) => {
                        if (rebuild.committed)
                          setDone({
                            path: file.path,
                            added: rebuild.newTransactions,
                            details: file.detailRows,
                          });
                      },
                    });
                  }}
                >
                  {include.isPending && include.variables === file.path
                    ? 'Importing…'
                    : 'Import this file'}
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {!onlyNew && others.length > 0 && (
        <details className="rounded-lg border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {countLabel(others.length, 'skipped file')} with nothing to import
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {others.map((file) => (
              <li key={file.path}>
                <span className="break-all font-medium text-foreground">{file.path}</span>:{' '}
                {file.error ??
                  `all ${countLabel(file.rows, 'row')} ${file.rows === 1 ? 'is' : 'are'} already imported from other files.`}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
