import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MAX_SEARCH_QUERY_LENGTH,
  type Me,
  type SearchResponse,
  type TaskDto,
} from '@brinketask/core';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { searchTasks } from './api/search';
import { ApiError } from './api/tasks';
import { dueLabel } from './view-format';

type Props = {
  profile: Me;
  revision: number;
  busy: boolean;
  open: (task: TaskDto) => void;
  complete: (task: TaskDto) => void;
  expired: () => void;
};

export function Search(props: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const q = text.trim();
  return (
    <section className="min-w-0 flex-1 p-4">
      <div role="search">
        <label htmlFor="search-query">{t('search.label')}</label>
        <Input
          id="search-query"
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {!q || q.length > MAX_SEARCH_QUERY_LENGTH ? (
        <p role="status">
          {!q ? t('search.hint') : t('search.long', { limit: MAX_SEARCH_QUERY_LENGTH })}
        </p>
      ) : (
        <Results key={JSON.stringify([q, props.revision])} {...props} q={q} />
      )}
    </section>
  );
}

function Results({ q, profile, busy, open, complete, expired }: Props & { q: string }) {
  const { t } = useTranslation();
  const [cursor, setCursor] = useState<string>();
  const [attempt, retry] = useState(0);
  const [page, setPage] = useState<SearchResponse>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reset, setReset] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await searchTasks({ q, ...(cursor && { cursor }) }, controller.signal);
        if (controller.signal.aborted) return;
        setPage((previous) => {
          const items = new Map((cursor ? previous?.items : [])?.map((task) => [task.id, task]));
          for (const task of response.items) items.set(task.id, task);
          return { items: [...items.values()], nextCursor: response.nextCursor };
        });
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.status === 401) expired();
        else if (
          cursor &&
          e instanceof ApiError &&
          e.status === 400 &&
          e.code === 'invalid_cursor'
        ) {
          setPage(undefined);
          setReset(true);
          setCursor(undefined);
          return;
        } else setError(true);
      }
      setLoading(false);
    }
    const timer = setTimeout(() => void read(), cursor || attempt ? 0 : 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, cursor, attempt, expired]);
  return (
    <>
      <p role="status">
        {reset && t('search.reset')}{' '}
        {loading
          ? t('session.loading')
          : error
            ? t('errors.failed')
            : page?.items.length === 0
              ? t('search.empty')
              : ''}
      </p>
      {page && page.items.length > 0 && (
        <>
          <h3 className="mt-4 font-medium">{t('search.results')}</h3>
          <ul aria-busy={loading}>
            {page.items.map((task) => (
              <li key={task.id} className="flex items-center gap-3 border-b">
                <Checkbox
                  className="size-6 border-muted-foreground"
                  id={'search-complete-' + task.id}
                  checked={task.status === 'completed'}
                  disabled={busy || task.status === 'completed'}
                  aria-label={t('shell.complete', { title: task.title })}
                  onCheckedChange={() => complete(task)}
                />
                <Button
                  id={'search-task-' + task.id}
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 flex-col items-start gap-1 py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                  onClick={() => open(task)}
                >
                  <span>{task.title}</span>
                  <small className="flex flex-wrap gap-x-3 text-muted-foreground">
                    <span>{task.list.name}</span>
                    {task.dueDate && (
                      <time dateTime={task.dueAt ?? task.dueDate}>{dueLabel(task, profile)}</time>
                    )}
                    {task.status === 'completed' && <span>{t('views.completed')}</span>}
                    {task.parent && <span>{t('views.parent', { title: task.parent.title })}</span>}
                  </small>
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      {error ? (
        <Button
          variant="outline"
          onClick={() => {
            setError(false);
            setLoading(true);
            retry((n) => n + 1);
          }}
        >
          {t('shell.retry')}
        </Button>
      ) : (
        page?.nextCursor && (
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => {
              setLoading(true);
              setReset(false);
              setCursor(page.nextCursor!);
            }}
          >
            {t('views.more')}
          </Button>
        )
      )}
    </>
  );
}
