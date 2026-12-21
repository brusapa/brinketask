import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { CompletedViewResponse, Me, TaskDto } from '@brinketask/core';
import { Button } from '@/components/ui/button';
import { completed } from './api/views';
import { ApiError, get } from './api/tasks';
import { dateLabel, instantLabel } from './view-format';

export function Completed({
  rowEvents,
  menuButton,
  selectionBar,
  marked,
  notice,
  revision,
  profile,
  expired,
  open,
}: {
  rowEvents: (task: { id: string }, visible: { id: string }[]) => React.HTMLAttributes<HTMLElement>;
  menuButton: (task: { id: string; title: string }) => ReactNode;
  selectionBar: (visible: { id: string }[]) => ReactNode;
  marked: string[];
  notice?: ReactNode;
  revision: number;
  profile: Me;
  expired: () => void;
  open: (task: TaskDto) => void;
}) {
  const { t } = useTranslation();
  const [page, setPage] = useState<CompletedViewResponse>();
  const [cursor, setCursor] = useState<string>();
  // Preserve the cursor chain once the reader starts loading older entries.
  const firstPageRevision = cursor === undefined ? revision : undefined;
  const [loadedRevision, setLoadedRevision] = useState<number>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState('');
  const [reset, setReset] = useState(false);
  const [busy, setBusy] = useState(true);
  const [selected, select] = useState<string>();
  useEffect(() => {
    let live = true;
    async function read() {
      try {
        const result = await completed(cursor);
        if (live) {
          setLoadedRevision(firstPageRevision);
          setError('');
          setPage((previous) => ({
            ...result,
            items: cursor ? [...previous!.items, ...result.items] : result.items,
          }));
        }
      } catch (e) {
        if (!live) return;
        if (cursor && e instanceof ApiError && e.status === 400 && e.code === 'invalid_cursor') {
          setPage(undefined);
          setReset(true);
          setCursor(undefined);
          return;
        }
        if (e instanceof ApiError && e.status === 401) expired();
        else setError(t(e instanceof ApiError ? `errors.${e.kind}` : 'errors.failed'));
      }
      if (live) setBusy(false);
    }
    void read();
    return () => {
      live = false;
    };
  }, [cursor, firstPageRevision, attempt, expired, t]);
  useEffect(() => {
    if (!selected) return;
    let live = true;
    get(selected)
      .then((task) => {
        if (live) {
          open(task);
          select(undefined);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) expired();
        else setError(t(e instanceof ApiError ? `errors.${e.kind}` : 'errors.failed'));
        select(undefined);
      });
    return () => {
      live = false;
    };
  }, [selected, open, expired, t]);
  const visible = [...new Set(page?.items.map((item) => item.taskId))].map((id) => ({ id }));
  return (
    <main className="task-list">
      <h1 id="list-heading" tabIndex={-1}>
        {t('views.completed')}
      </h1>
      <p className="text-sm text-muted-foreground">
        {dateLabel(
          Temporal.Now.instant().toZonedDateTimeISO(profile.timeZone).toPlainDate(),
          profile.dateFormat,
        )}
      </p>
      {notice}
      <p role="status">
        {busy
          ? t('session.loading')
          : reset
            ? t('views.reset')
            : page?.items.length === 0
              ? t('views.emptyCompleted')
              : ''}
      </p>
      {selectionBar(visible)}
      <ul aria-busy={busy || (!error && firstPageRevision !== loadedRevision)}>
        {page?.items.map((item) => (
          <li
            {...rowEvents({ id: item.taskId }, visible)}
            data-marked={marked.includes(item.taskId) || undefined}
            key={item.id}
            className="group data-[marked]:bg-primary/15 border-b py-2"
          >
            <Button
              data-task-title
              aria-description={marked.includes(item.taskId) ? t('order.marked') : undefined}
              variant="ghost"
              className="h-auto max-w-full whitespace-normal text-left"
              onClick={() => select(item.taskId)}
            >
              {item.title}
            </Button>
            {menuButton({ id: item.taskId, title: item.title })}
            <div className="flex flex-wrap items-center gap-2 px-3 text-sm text-muted-foreground">
              <span
                className="size-2 rounded-full border"
                style={{ backgroundColor: item.listColor ?? undefined }}
              />
              {item.listName}
              <time dateTime={item.completedAt}>{instantLabel(item.completedAt, profile, t)}</time>
              {item.isRecurring && <span>{t('views.recurring')}</span>}
              {item.parent && t('views.parent', { title: item.parent.title })}
            </div>
          </li>
        ))}
      </ul>
      {error ? (
        <div role="alert">
          {error}{' '}
          <Button
            variant="outline"
            onClick={() => {
              setPage(undefined);
              setCursor(undefined);
              setBusy(true);
              setError('');
              retry((n) => n + 1);
            }}
          >
            {t('shell.retry')}
          </Button>
        </div>
      ) : (
        page?.nextCursor && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setReset(false);
              setBusy(true);
              setCursor(page.nextCursor!);
            }}
          >
            {t('views.more')}
          </Button>
        )
      )}
    </main>
  );
}
