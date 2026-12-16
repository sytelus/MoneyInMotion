import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useChangeStatements } from '../../api/hooks.js';
import type { StatementChangeResult } from '../../api/imports.js';
import { Button } from '../ui/button.js';

/** Remove one stored file, uploaded or copied in by hand, after a confirmation. */
export function RemoveStatement({
  path,
  onRemoved,
}: {
  path: string;
  onRemoved: (result: StatementChangeResult) => void;
}) {
  const change = useChangeStatements();
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>
        <Trash2 aria-hidden className="mr-1.5 h-4 w-4" />
        Remove file…
      </Button>
    );
  return (
    <div className="w-full space-y-2 text-sm">
      <p>
        {change.error
          ? `${change.error.message} The file is as it was.`
          : 'Move this file out of your account folder and rebuild? Its transactions leave the history. A copy is kept, and Import history can put it back.'}
      </p>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={change.isPending}
          onClick={() => change.mutate({ action: 'remove', path }, { onSuccess: onRemoved })}
        >
          {change.isPending ? 'Removing…' : 'Remove file'}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={change.isPending}
          onClick={() => setConfirming(false)}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
