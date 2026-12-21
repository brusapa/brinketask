import { useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  applyDismissals,
  parseQuickAdd,
  QUICK_ADD_WEEK_STARTS,
  type Me,
  type QuickAddEntity,
} from '@brinketask/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import * as api from './api/tasks';
import type { CreateDraft } from './api/tasks';
import { Notices, type Notice } from './Notices';
import { dueLabel } from './view-format';

export function QuickAdd({
  listId,
  lists,
  tags,
  profile,
  readOnly,
  busy,
  submit,
  clock = Temporal.Now.instant,
}: {
  listId: string;
  lists: QuickAddEntity[];
  tags: QuickAddEntity[];
  profile: Me;
  readOnly: boolean;
  busy: boolean;
  submit: (draft: CreateDraft, clear: () => void) => void;
  clock?: () => Temporal.Instant;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState('');
  const [instant, setInstant] = useState(clock);
  const [dismissed, setDismissed] = useState<string[]>([]);
  function parse(value: string, at: Temporal.Instant) {
    return parseQuickAdd(value, {
      now: at.toZonedDateTimeISO(profile.timeZone),
      locale: 'en',
      dateOrder: profile.dateFormat === 'MM/dd/yyyy' ? 'mdy' : 'dmy',
      weekStart: QUICK_ADD_WEEK_STARTS[Number(profile.weekStart) - 1] ?? 'monday',
      tags,
      lists,
    });
  }
  const result = parse(raw, instant);
  function edit(value: string) {
    const at = clock();
    if (dismissed.length) {
      const next = parse(value, at).tokens;
      setDismissed(
        result.tokens
          .filter(
            (token) =>
              dismissed.includes(token.id) &&
              next.some((candidate) => candidate.id === token.id && candidate.text === token.text),
          )
          .map((token) => token.id),
      );
    }
    setRaw(value);
    setInstant(at);
  }
  const parsed = applyDismissals(result, dismissed);
  const date = parsed.date;
  const dueDate = date?.date.toString();
  const dueTime = date?.kind === 'datetime' ? date.time.toString({ smallestUnit: 'minute' }) : null;
  return (
    <form
      className="relative mt-3 mb-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (readOnly) return;
        submit(
          {
            title: parsed.title,
            listId: parsed.listId ?? listId,
            ...(parsed.tagIds.length && { tagIds: [...parsed.tagIds].sort() }),
            ...(parsed.priority && { priority: parsed.priority }),
            ...(date &&
              dueDate && { dateKind: date.kind === 'datetime' ? 'datetime' : 'allday', dueDate }),
            ...(dueTime && { dueTime, timeZone: null }),
          },
          () => edit(''),
        );
      }}
    >
      <Plus
        className="pointer-events-none absolute top-3 left-3 size-4 text-primary"
        aria-hidden="true"
      />
      <Input
        ref={input}
        className="h-11 border-primary/40 bg-muted/40 pl-10"
        id="quick-add"
        aria-keyshortcuts="N Q"
        aria-label={t('shell.add')}
        placeholder={t('visual.syntax')}
        value={raw}
        readOnly={readOnly}
        aria-busy={busy}
        maxLength={500}
        onChange={(event) => edit(event.target.value)}
      />
      <div aria-live="polite" aria-relevant="all" className="flex flex-wrap gap-1">
        {parsed.tokens.map((token) => {
          const value =
            token.type === 'date'
              ? dueLabel({ dueDate: dueDate ?? null, dueTime, dueAt: null }, profile, t)
              : token.type === 'priority'
                ? t(`priority.p${token.value}`)
                : token.value.name;
          return (
            <Button
              key={token.id}
              type="button"
              variant="secondary"
              size="xs"
              className="mt-1 max-w-full"
              disabled={readOnly}
              aria-label={t(`quickAdd.${token.type}`, { value })}
              onClick={() => {
                input.current?.focus();
                setDismissed((prev) => [...prev, token.id]);
              }}
            >
              <span className="truncate">{value}</span>
              <X aria-hidden="true" />
            </Button>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{t('visual.supports')}</span>
        <span className="flex flex-wrap gap-x-2 max-sm:hidden">
          {[
            [t('shortcutKeys.new'), t('shortcutLabels.new')],
            [t('shortcutKeys.search'), t('shortcutLabels.search')],
            [t('shortcutKeys.select'), t('shortcutLabels.select')],
            [t('shortcutKeys.reorder'), t('shortcutLabels.reorder')],
          ].map(([key, label]) => (
            <span key={key}>
              <kbd className="rounded border bg-muted px-1">{key}</kbd> {label}
            </span>
          ))}
        </span>
      </div>
    </form>
  );
}

export function TaskComposer({
  run,
  created,
  ...props
}: Omit<Parameters<typeof QuickAdd>[0], 'submit'> & {
  run: (write: () => Promise<void>) => Promise<void>;
  created: (task: import('@brinketask/core').TaskDto, confirmation: string) => void;
}) {
  const { t } = useTranslation();
  const pending = useRef<{ fingerprint: string; id: string } | null>(null);
  return (
    <QuickAdd
      {...props}
      submit={(body, clear) => {
        if (props.readOnly) return;
        void run(() => {
          if (!body.title) throw new api.ApiError('invalid_title', 400);
          return create();
        });
        async function create() {
          const fingerprint = JSON.stringify(body);
          if (pending.current?.fingerprint !== fingerprint)
            pending.current = { fingerprint, id: api.newTaskId() };
          try {
            const task = await api.create({ ...body, id: pending.current.id });
            const list = props.lists.find((entry) => entry.id === task.listId);
            created(task, list ? t('quickAdd.addedToList', { name: list.name }) : t('shell.saved'));
          } catch (error) {
            if (api.isDefinitiveCreateFailure(error)) pending.current = null;
            throw error;
          }
          pending.current = null;
          clear();
        }
      }}
    />
  );
}

export function CompletedQuickAdd({
  onExpired,
  countsChanged,
  ...props
}: Omit<Parameters<typeof TaskComposer>[0], 'run' | 'created' | 'busy' | 'readOnly'> & {
  onExpired: () => void;
  countsChanged: () => void;
}) {
  const { t } = useTranslation();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState<Notice>();
  return (
    <>
      <TaskComposer
        {...props}
        busy={busy}
        readOnly={busy}
        created={(_task, text) => {
          countsChanged();
          notify({ text, duration: 3000 });
        }}
        run={async (write) => {
          if (lock.current) return;
          lock.current = true;
          setBusy(true);
          try {
            await write();
          } catch (e) {
            if (e instanceof api.ApiError && e.kind === 'unauthenticated') onExpired();
            else
              notify({
                text: t(e instanceof api.ApiError ? `errors.${e.kind}` : 'errors.failed'),
                error: true,
                duration: 10000,
              });
          } finally {
            lock.current = false;
            setBusy(false);
          }
        }}
      />
      <Notices notice={notice} dismiss={notify} busy={busy} host={null} />
    </>
  );
}
