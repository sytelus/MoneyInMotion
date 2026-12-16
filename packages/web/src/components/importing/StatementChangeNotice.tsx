import type { StatementChangeResult } from '../../api/imports.js';
import { countLabel } from '../../lib/utils.js';
import { Notice } from '../ui/notice.js';

/** What taking statements out, or putting them back, did. */
export function StatementChangeNotice({
  result,
  action,
}: {
  result: StatementChangeResult;
  action: 'undo' | 'put-back' | 'remove';
}) {
  const { rebuild, changed, kept } = result;
  const files = countLabel(changed.length, 'file');
  return (
    <Notice
      tone={rebuild.committed ? 'success' : 'error'}
      title={
        rebuild.committed
          ? `${files} ${action === 'put-back' ? 'put back' : 'taken out'}`
          : 'Nothing was changed, because the rebuild failed'
      }
    >
      {rebuild.committed
        ? `The history now has ${rebuild.totalTransactions.toLocaleString()} records.${
            action === 'remove' ? ' You can put the file back from Import history.' : ''
          }`
        : `The files are as they were. ${rebuild.failedFiles.map((file) => `${file.path}: ${file.error}`).join(' ')}`}
      {kept.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {kept.map((file) => (
            <li key={file.path}>
              Left {file.path}. {file.reason}
            </li>
          ))}
        </ul>
      )}
    </Notice>
  );
}
