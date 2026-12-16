import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createBackup, listBackups, type BackupList } from '../../api/backups.js';
import { countLabel, formatDate } from '../../lib/utils.js';
import { Button, buttonClassName } from '../ui/button.js';
import { Notice } from '../ui/notice.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A backup older than this is worth a reminder, if anything changed since. */
const OLD_AFTER_DAYS = 30;
const SNOOZE_DAYS = 7;
const SNOOZE_KEY = 'mim-backup-reminder-until';

/**
 * Days since the newest backup when a new one is due: `null` when there is
 * none at all, `undefined` when nothing needs saying.
 */
export function backupDue(list: BackupList, now: number): number | null | undefined {
  if (!list.dataChangedAt) return undefined;
  const newest = Math.max(...list.backups.map((backup) => Date.parse(backup.modifiedAt)));
  if (!list.backups.length) return null;
  const days = Math.floor((now - newest) / DAY_MS);
  return days >= OLD_AFTER_DAYS && Date.parse(list.dataChangedAt) > newest ? days : undefined;
}

function snoozedUntil(): number {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** Offers a backup when the last one is old and the data has changed since. */
export function BackupReminder() {
  const queryClient = useQueryClient();
  const [openedAt] = useState(() => Date.now());
  const [snoozed, setSnoozed] = useState(() => snoozedUntil() > Date.now());
  const list = useQuery({ queryKey: ['backups'], queryFn: listBackups });
  const backup = useMutation({
    mutationFn: createBackup,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['backups'] }),
  });
  if (backup.data)
    return (
      <Notice tone="success" title="Backup saved">
        {backup.data.path}. The ZIP isn’t encrypted; keep a protected copy on another device.
      </Notice>
    );
  const days = list.data ? backupDue(list.data, openedAt) : undefined;
  if (snoozed || days === undefined) return null;
  return (
    <Notice
      tone={backup.error ? 'error' : 'warning'}
      title={
        backup.error
          ? 'The backup was not saved'
          : days === null
            ? 'You have no backup yet'
            : `Your last backup is ${countLabel(days, 'day')} old`
      }
      actions={
        <>
          <Button size="sm" disabled={backup.isPending} onClick={() => backup.mutate()}>
            {backup.isPending ? 'Backing up…' : 'Back up now'}
          </Button>
          <Link className={buttonClassName({ size: 'sm', variant: 'outline' })} to="/settings">
            Backup settings
          </Link>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              try {
                localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_DAYS * DAY_MS));
              } catch {
                // Without storage the reminder only stays away until the page reloads.
              }
              setSnoozed(true);
            }}
          >
            Remind me in a week
          </Button>
        </>
      }
    >
      {backup.error
        ? backup.error.message
        : `Your history or rules changed on ${formatDate(list.data!.dataChangedAt!)}. A backup saves your statements, settings, and every correction in one ZIP in ${list.data!.directory}.`}
    </Notice>
  );
}
