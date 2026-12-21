import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  initialQuery?: string | undefined;
  rowEvents?: (task: TaskDto, rows: TaskDto[]) => React.HTMLAttributes<HTMLElement>;
  menuButton?: (task: TaskDto) => React.ReactNode;
  selectionBar?: (rows: TaskDto[]) => React.ReactNode;
  marked?: string[];
  profile: Me;
  revision: number;
  busy: boolean;
  open: (task: TaskDto) => void;
  complete: (task: TaskDto) => void;
  expired: () => void;
};

export function Search(props: Props) {
  const { t } = useTranslation();
  const [text, setText] = useState(props.initialQuery ?? '');
  const [message, setMessage] = useState('');
  const q = text.trim();
  return (
    <section className="min-w-0 flex-1 p-4">
      <div role="search">
        <label htmlFor="search-query">{t('search.label')}</label>
        <Input
          id="search-query"
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value.replaceAll('\0', ''))}
        />
      </div>
      <p role="status">
        {!q
          ? t('search.hint')
          : q.length > MAX_SEARCH_QUERY_LENGTH
            ? t('search.long', { limit: MAX_SEARCH_QUERY_LENGTH })
            : message}
      </p>
      {q && q.length <= MAX_SEARCH_QUERY_LENGTH && (
        <Results key={q} {...props} q={q} announce={setMessage} />
      )}
    </section>
  );
}

type PageRequest = {
  revision: number;
  cursor?: string;
  debounce?: boolean;
  reset?: boolean;
};

function Results({
  q,
  revision,
  profile,
  busy,
  open,
  complete,
  expired,
  rowEvents,
  menuButton,
  selectionBar,
  marked,
  announce,
}: Props & { q: string; announce: (message: string) => void }) {
  const { t } = useTranslation();
  const [request, setRequest] = useState<PageRequest>({ revision, debounce: true });
  const [page, setPage] = useState<SearchResponse>();
  const loadedPages = useRef(0);
  const focusedRow = useRef<HTMLButtonElement | null>(null);
  const [outcome, setOutcome] = useState<{
    revision: number;
    request: PageRequest;
    error?: 'failed' | 'invalid_query' | 'query_too_long';
  }>();
  const loading = outcome?.revision !== revision || outcome.request !== request;
  const error = !loading && outcome.error;
  const reset = request.revision === revision && request.reset;
  let message = '';
  if (loading) message = t('session.loading');
  else if (error === 'invalid_query') message = t('search.invalid');
  else if (error === 'query_too_long')
    message = t('search.long', { limit: MAX_SEARCH_QUERY_LENGTH });
  else if (error) message = t('errors.failed');
  else if (page?.items.length === 0) message = t('search.empty');
  useEffect(() => {
    announce(reset ? [t('search.reset'), message].filter(Boolean).join(' ') : message);
  }, [announce, message, reset, t]);

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const appendCursor = request.revision === revision ? request.cursor : undefined;
      const count = appendCursor || reset ? 1 : Math.max(1, loadedPages.current);
      let cursor = appendCursor;
      try {
        const items: SearchResponse['items'] = [];
        let pagesRead = 0;
        do {
          const response = await searchTasks({ q, cursor }, controller.signal);
          if (controller.signal.aborted) return;
          items.push(...response.items);
          cursor = response.nextCursor ?? undefined;
          pagesRead++;
        } while (cursor && pagesRead < count);

        loadedPages.current = appendCursor ? loadedPages.current + 1 : pagesRead;
        const active = document.activeElement;
        focusedRow.current =
          active instanceof HTMLButtonElement && active.id.startsWith('search-task-')
            ? active
            : null;
        const nextCursor = cursor ?? null;
        setPage((previous) => {
          const merged = new Map(
            (appendCursor ? previous?.items : [])?.map((task) => [task.id, task]),
          );
          for (const task of items) merged.set(task.id, task);
          return { items: [...merged.values()], nextCursor };
        });
        setOutcome({ revision, request });
      } catch (e) {
        if (controller.signal.aborted) return;
        const code = e instanceof ApiError && e.status === 400 ? e.code : undefined;
        if (e instanceof ApiError && e.status === 401) expired();
        else if (cursor && code === 'invalid_cursor') setRequest({ revision, reset: true });
        else {
          const error = code === 'invalid_query' || code === 'query_too_long' ? code : 'failed';
          setOutcome({ revision, request, error });
        }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (request.debounce && request.revision === revision)
      timer = setTimeout(() => void read(), 250);
    else void read();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, revision, request, reset, expired]);

  useLayoutEffect(() => {
    // Reordering a keyed row can blur its button when the DOM node moves.
    if (document.activeElement === document.body && focusedRow.current?.isConnected)
      focusedRow.current.focus();
    focusedRow.current = null;
  }, [page]);
  return (
    <>
      {page && page.items.length > 0 && (
        <>
          <h3 className="mt-4 font-medium">{t('search.results')}</h3>
          {selectionBar?.(page.items)}
          <ul aria-busy={loading}>
            {page.items.map((task) => (
              <li
                {...rowEvents?.(task, page.items)}
                data-marked={marked?.includes(task.id) || undefined}
                key={task.id}
                className="group data-[marked]:bg-primary/15 flex items-center gap-3 border-b"
              >
                <Checkbox
                  className="size-6 border-muted-foreground"
                  id={'search-complete-' + task.id}
                  checked={task.status === 'completed'}
                  disabled={busy || task.status === 'completed'}
                  aria-label={t('shell.complete', { title: task.title })}
                  onCheckedChange={() => complete(task)}
                />
                <Button
                  data-task-title
                  aria-description={marked?.includes(task.id) ? t('order.marked') : undefined}
                  id={'search-task-' + task.id}
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 flex-col items-start gap-1 py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                  onClick={() => open(task)}
                >
                  <span>{task.title}</span>
                  <small className="flex flex-wrap gap-x-3 text-muted-foreground">
                    <span>{task.list.name}</span>
                    {task.dueDate && (
                      <time dateTime={task.dueAt ?? task.dueDate}>
                        {dueLabel(task, profile, t)}
                      </time>
                    )}
                    {task.status === 'completed' && <span>{t('views.completed')}</span>}
                    {task.parent && <span>{t('views.parent', { title: task.parent.title })}</span>}
                  </small>
                </Button>
                {menuButton?.(task)}
              </li>
            ))}
          </ul>
        </>
      )}
      {error === 'failed' && (
        <Button variant="outline" onClick={() => setRequest({ ...request, debounce: false })}>
          {t('shell.retry')}
        </Button>
      )}
      {!error && page?.nextCursor && (
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => setRequest({ revision, cursor: page.nextCursor! })}
        >
          {t('views.more')}
        </Button>
      )}
    </>
  );
}
