import { useCallback, useState } from 'react';
import type { RuleChange } from '../../api/client.js';
import { useManageRules } from '../../api/hooks.js';
import { Button } from '../ui/button.js';
import { Notice } from '../ui/notice.js';

export interface ReviewActions {
  /** Save a decision, then say `message` with an Undo. */
  apply: (changes: RuleChange[], message: string) => void;
  pending: boolean;
}

/** Saves one-click decisions and keeps the last one undoable. */
export function useReviewActions() {
  const { mutate, isPending } = useManageRules();
  const [done, setDone] = useState<{ message: string; undo: RuleChange[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    (changes: RuleChange[], message: string, undoable: boolean) => {
      if (!changes.length) return;
      setError(null);
      mutate(changes, {
        onSuccess: () =>
          setDone({
            message,
            undo: undoable
              ? changes.map(({ previous, next }) => ({ previous: next, next: previous }))
              : [],
          }),
        onError: (failure) =>
          setError(failure instanceof Error ? failure.message : 'The decision could not be saved.'),
      });
    },
    [mutate],
  );
  const apply = useCallback(
    (changes: RuleChange[], message: string) => save(changes, message, true),
    [save],
  );

  const status = (
    <div className="sticky top-2 z-10 empty:hidden" aria-live="polite">
      {isPending ? (
        <Notice tone="info" title="Saving…" />
      ) : error ? (
        <Notice
          tone="error"
          title="Nothing was changed"
          actions={
            <Button size="sm" variant="outline" onClick={() => setError(null)}>
              Dismiss
            </Button>
          }
        >
          {error}
        </Notice>
      ) : done ? (
        <Notice
          tone="success"
          title={done.message}
          actions={
            <>
              {done.undo.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => save(done.undo, 'Undone.', false)}
                >
                  Undo
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setDone(null)}>
                Dismiss
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
  return { actions: { apply, pending: isPending } satisfies ReviewActions, status };
}
