import { TaskDrag } from './task-order';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  ChevronRight,
  Ellipsis,
  CalendarDays,
  CalendarClock,
  CalendarRange,
  CircleCheck,
  Folder,
  Tag,
  FolderPlus,
  Inbox,
  List,
  ListPlus,
  Plus,
} from 'lucide-react';
import {
  generateKeyBetween,
  orgNameSchema,
  type CountsResponse,
  type FolderDto,
  type ListDto,
  type TagDto,
} from '@brinketask/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ApiError, newTaskId } from './api/tasks';
import { folders, projects, tags, type Organization } from './api/org';
import type { SmartView } from './api/views';

const resources = { folders, lists: projects, tags };
type Kind = keyof typeof resources;
type Row = FolderDto | ListDto | TagDto;
type Editor = {
  folderId?: string;
  kind: Kind;
  row?: Row;
  deleting?: boolean;
  trigger: HTMLElement;
};
const palette = {
  blue: '#2563eb',
  green: '#15803d',
  purple: '#9333ea',
  orange: '#c2410c',
} as const;

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function useReorderFocus(org: Organization) {
  const pendingId = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (pendingId.current) {
      document.getElementById(pendingId.current)?.focus();
      pendingId.current = undefined;
    }
  }, [org]);
  return (id: string) => {
    pendingId.current = id;
  };
}

export function OrganizationNav({
  org,
  counts,
  changed,
  selectView,
  reload,
  tasksChanged,
  expired,
  active,
  select,
}: {
  org: Organization;
  counts?: CountsResponse | undefined;
  selectView: (view: SmartView) => void;
  reload: () => Promise<void>;
  tasksChanged: () => void;
  changed: (value: Organization) => void;
  expired: () => void;
  active: string | undefined;
  select: (list: ListDto) => void;
}) {
  const { t } = useTranslation();
  const [editor, edit] = useState<Editor>();
  const [collapsed, collapse] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [needsReload, setNeedsReload] = useState<false | 'tasks' | 'organization'>(false);
  const [notice, notify] = useState('');
  const [fieldError, invalid] = useState('');
  const [pending, setPending] = useState<{ fingerprint: string; id: string }>();
  const taskDrag = useContext(TaskDrag);
  const [target, setTarget] = useState<string>();
  const [drag, setDrag] = useState<string>();
  const nav = useRef<HTMLElement>(null);
  const requestReorderFocus = useReorderFocus(org);
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const menu = nav.current?.querySelector<HTMLDetailsElement>('details[open]');
      if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, []);
  function open(value: Editor) {
    setPending(undefined);
    invalid('');
    edit(value);
  }
  async function refresh(message: string, affectsTasks = false) {
    const refreshTasks = affectsTasks || needsReload === 'tasks';
    try {
      await reload();
      if (refreshTasks) tasksChanged();
      setNeedsReload(false);
      notify(message);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) expired();
      else {
        setNeedsReload(refreshTasks ? 'tasks' : 'organization');
        notify(t('errors.failed'));
      }
    }
  }
  async function mutate(action: () => Promise<unknown>, rollback?: () => void) {
    if (busy) return;
    setBusy(true);
    notify('');
    invalid('');
    const affectsTasks =
      !!editor?.row && (editor.kind === 'lists' || (editor.kind === 'tags' && editor.deleting));
    try {
      await action();
      await refresh(t('shell.saved'), affectsTasks);
      edit(undefined);
    } catch (e) {
      rollback?.();
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408)
        setPending(undefined);
      if (e instanceof ApiError && e.status === 401) expired();
      else if (e instanceof ApiError && e.code === 'tag_name_conflict') invalid(t('org.duplicate'));
      else if (e instanceof ApiError && (e.kind === 'version_conflict' || e.kind === 'not_found')) {
        await refresh(
          t(e.kind === 'version_conflict' ? 'org.conflict' : 'errors.not_found'),
          affectsTasks,
        );
        edit(undefined);
      } else if (editor) invalid(t('errors.failed'));
      else notify(t('errors.failed'));
    } finally {
      setBusy(false);
    }
  }
  function save(form: FormData) {
    if (!editor) return;
    const { kind, row, deleting } = editor;
    if (deleting && row) return void mutate(() => resources[kind].remove(row.id, row.version));
    const parsed = orgNameSchema.safeParse(form.get('name'));
    if (!parsed.success) return invalid(t('org.invalid'));
    const name = parsed.data;
    const optional = (key: string) => {
      const value = form.get(key);
      return typeof value === 'string' && value ? value : null;
    };
    const color = optional('color');
    const folderId = optional('folder');
    const body = {
      name,
      ...(kind !== 'folders' && { color }),
      ...(kind === 'lists' && { folderId }),
    };
    if (row)
      return void mutate(() => resources[kind].patch(row.id, { ...body, version: row.version }));
    const fingerprint = JSON.stringify(body);
    const id = pending?.fingerprint === fingerprint ? pending.id : newTaskId();
    setPending({ fingerprint, id });
    void mutate(() =>
      kind === 'lists'
        ? projects.create({ id, name, color, folderId })
        : kind === 'tags'
          ? tags.create({ id, name, color })
          : folders.create({ id, name }),
    );
  }
  function reorder(
    kind: 'lists' | 'folders',
    siblings: (ListDto | FolderDto)[],
    from: number,
    to: number,
    focusId?: string,
  ) {
    const row = siblings[from];
    if (busy || !row || from === to || to < 0 || to >= siblings.length) return;
    const rest = siblings.filter((item) => item.id !== row.id);
    void mutate(
      async () => {
        const sortKey = generateKeyBetween(
          rest[to - 1]?.sortKey ?? null,
          rest[to]?.sortKey ?? null,
        );
        const replace = <R extends FolderDto>(items: R[]) =>
          items
            .map((item) => (item.id === row.id ? { ...item, sortKey } : item))
            .sort(
              (a, b) =>
                Number('kind' in b && b.kind === 'inbox') -
                  Number('kind' in a && a.kind === 'inbox') ||
                compareText(a.sortKey, b.sortKey) ||
                compareText(a.id, b.id),
            );
        if (focusId) requestReorderFocus(focusId);
        changed(
          kind === 'lists'
            ? { ...org, lists: replace(org.lists) }
            : { ...org, folders: replace(org.folders) },
        );
        await resources[kind].patch(row.id, { version: row.version, sortKey });
      },
      () => changed(org),
    );
  }
  function add(kind: Kind) {
    return (
      <Button
        title={t(`org.create_${kind}`)}
        id={'add-' + kind}
        variant="ghost"
        size="icon"
        aria-label={t(`org.create_${kind}`)}
        disabled={busy}
        onClick={(e) => open({ kind, trigger: e.currentTarget })}
      >
        <>{kind === 'folders' ? <FolderPlus /> : kind === 'lists' ? <ListPlus /> : <Plus />}</>
      </Button>
    );
  }
  function item(kind: Kind, row: Row, siblings: (ListDto | FolderDto)[] = []) {
    const list = 'kind' in row ? row : undefined;
    const inbox = list?.kind === 'inbox';
    const count = inbox
      ? counts?.smart.inbox
      : kind !== 'folders'
        ? counts?.[kind][row.id]
        : undefined;
    const folded = collapsed.includes(row.id);
    const index = siblings.findIndex((item) => item.id === row.id);
    function action(deleting: boolean, button: HTMLElement) {
      const details = button.closest('details')!;
      details.open = false;
      open({ kind, row, deleting, trigger: details.querySelector('summary')! });
    }
    function openOptions(el: HTMLElement) {
      const details = el.querySelector('details');
      if (!details) return;
      details.open = true;
      details.querySelector('button')?.focus();
    }
    const label = (
      <>
        {inbox ? (
          <Inbox />
        ) : kind === 'tags' ? (
          <Tag style={{ color: 'color' in row ? (row.color ?? undefined) : undefined }} />
        ) : kind === 'folders' ? (
          <Folder />
        ) : 'color' in row ? (
          <span
            className="size-3 shrink-0 rounded-full border"
            style={{ backgroundColor: row.color ?? 'var(--muted-foreground)' }}
          />
        ) : list ? (
          <List />
        ) : null}
        <span className="truncate">{row.name}</span>
        {count !== undefined && (
          <small aria-hidden="true" className="ml-auto tabular-nums">
            {count}
          </small>
        )}
      </>
    );
    return (
      <div
        key={row.id}
        className={
          'flex items-center rounded ' +
          (target === row.id ? 'bg-primary/20 ring-2 ring-primary' : '')
        }
        onContextMenu={(e) => {
          if (inbox) return;
          e.preventDefault();
          openOptions(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (!inbox && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
            e.preventDefault();
            openOptions(e.currentTarget);
          }
        }}
        draggable={!inbox && kind !== 'tags' && !busy}
        onDragStart={(e) => {
          setDrag(row.id);
          e.dataTransfer.setData('text/plain', row.id);
        }}
        onDragEnd={() => {
          setDrag(undefined);
        }}
        onDragOver={(e) => {
          if (list && taskDrag.current?.accepts(list)) {
            e.preventDefault();
            setTarget(row.id);
            return;
          }
          if (index >= 0 && siblings.some((r) => r.id === drag)) e.preventDefault();
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          )
            return;
          setTarget((current) => (current === row.id ? undefined : current));
        }}
        onDrop={(e) => {
          setTarget(undefined);
          if (taskDrag.current) {
            if (list && taskDrag.current.accepts(list)) {
              e.preventDefault();
              taskDrag.current.move(list);
            }
            taskDrag.current = null;
            return;
          }
          e.preventDefault();
          if (kind !== 'tags')
            reorder(
              kind,
              siblings,
              siblings.findIndex((r) => r.id === drag),
              index,
            );
          setDrag(undefined);
        }}
      >
        {list || kind === 'tags' ? (
          <Button
            variant="ghost"
            className="min-w-0 flex-1 justify-start aria-[current=page]:bg-primary/10"
            aria-description={count === undefined ? undefined : t('shell.count', { count })}
            aria-current={
              active === (kind === 'tags' ? 'tag/' + row.id : row.id) ? 'page' : undefined
            }
            onClick={() => (list ? select(list) : selectView(`tag/${row.id}`))}
          >
            {label}
          </Button>
        ) : (
          <Button
            variant="ghost"
            className="min-w-0 flex-1 justify-start"
            aria-expanded={!folded}
            onClick={() =>
              collapse(folded ? collapsed.filter((id) => id !== row.id) : [...collapsed, row.id])
            }
          >
            {folded ? <ChevronRight /> : <ChevronDown />}
            {label}
          </Button>
        )}
        {!inbox && (
          <details
            className="relative"
            name="organization-options"
            onKeyDown={(e) => {
              if (e.currentTarget.open && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
                const buttons = Array.from(
                  e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
                );
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                const next =
                  e.key === 'Home'
                    ? 0
                    : e.key === 'End'
                      ? buttons.length - 1
                      : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
                        buttons.length;
                e.preventDefault();
                buttons[next]?.focus();
                return;
              }
              if (e.key !== 'Escape' || !e.currentTarget.open) return;
              e.preventDefault();
              e.currentTarget.open = false;
              e.currentTarget.querySelector('summary')?.focus();
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
            }}
          >
            <summary
              id={'options-' + kind + '-' + row.id}
              className="grid size-8 cursor-pointer place-items-center rounded"
              aria-label={t('org.options', { name: row.name })}
            >
              <Ellipsis />
            </summary>
            <div className="absolute right-0 z-10 grid w-max rounded border bg-popover p-1 shadow">
              <Button
                variant="ghost"
                disabled={busy}
                onClick={(e) => action(false, e.currentTarget)}
              >
                {t('org.edit')}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={(e) => action(true, e.currentTarget)}
              >
                {t('org.delete')}
              </Button>
              {kind === 'folders' && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={(e) => {
                    const details = e.currentTarget.closest('details')!;
                    details.open = false;
                    open({
                      kind: 'lists',
                      folderId: row.id,
                      trigger: details.querySelector('summary')!,
                    });
                  }}
                >
                  {t('menu.newList')}
                </Button>
              )}
              {kind !== 'tags' &&
                ([-1, 1] as const).map((delta) => (
                  <Button
                    variant="ghost"
                    key={delta}
                    disabled={busy || !siblings[index + delta]}
                    onClick={(e) => {
                      const menu = e.currentTarget.closest('details')!;
                      menu.open = false;
                      reorder(
                        kind,
                        siblings,
                        index,
                        index + delta,
                        menu.querySelector('summary')!.id,
                      );
                    }}
                  >
                    {t(delta < 0 ? 'org.up' : 'org.down')}
                  </Button>
                ))}
            </div>
          </details>
        )}
      </div>
    );
  }
  function group(folderId: string | null) {
    const siblings = org.lists.filter((l) => l.kind !== 'inbox' && l.folderId === folderId);
    return siblings.map((l) => item('lists', l, siblings));
  }
  const row = editor?.row;
  const color = row && 'color' in row ? row.color : null;
  return (
    <nav ref={nav} aria-label={t('shell.lists')}>
      {(['today', 'tomorrow', 'next7', 'completed'] as const).map((view) => (
        <div key={view}>
          {view === 'completed' &&
            org.lists.filter((l) => l.kind === 'inbox').map((l) => item('lists', l))}
          <Button
            variant="ghost"
            className="w-full justify-start aria-[current=page]:bg-primary/10"
            aria-description={
              view !== 'completed' && counts
                ? t('shell.count', { count: counts.smart[view] })
                : undefined
            }
            aria-current={active === view ? 'page' : undefined}
            onClick={() => selectView(view)}
          >
            {view === 'today' ? (
              <CalendarDays />
            ) : view === 'tomorrow' ? (
              <CalendarClock />
            ) : view === 'next7' ? (
              <CalendarRange />
            ) : (
              <CircleCheck />
            )}
            {t(`views.${view}`)}
            {counts && view !== 'completed' && (
              <small aria-hidden="true" className="ml-auto tabular-nums">
                {counts?.smart[view]}
              </small>
            )}
          </Button>
        </div>
      ))}
      <div className="flex items-center">
        <h2 className="flex-1">{t('shell.lists')}</h2>
        {add('folders')}
        {add('lists')}
      </div>
      {org.folders.map((f) => (
        <div key={f.id}>
          {item('folders', f, org.folders)}
          {!collapsed.includes(f.id) && <div className="ml-3 border-l pl-1">{group(f.id)}</div>}
        </div>
      ))}
      {group(null)}
      <div className="mt-4 flex items-center">
        <h2 className="flex-1">{t('org.tags')}</h2>
        {add('tags')}
      </div>
      {org.tags.map((tag) => item('tags', tag))}
      <p role="status">{notice}</p>
      {needsReload && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            notify('');
            setBusy(true);
            void refresh('').finally(() => setBusy(false));
          }}
        >
          {t('shell.retry')}
        </Button>
      )}
      <Dialog
        open={!!editor}
        onOpenChange={(v) => {
          if (!v && !busy) edit(undefined);
        }}
      >
        {editor && (
          <DialogContent
            {...(!editor.deleting && { 'aria-describedby': undefined })}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              (editor.trigger.isConnected
                ? editor.trigger
                : document.getElementById('add-' + editor.kind)
              )?.focus();
            }}
          >
            <DialogTitle>
              {t(
                editor.deleting
                  ? `org.delete_${editor.kind}`
                  : row
                    ? `org.edit_${editor.kind}`
                    : `org.create_${editor.kind}`,
              )}
            </DialogTitle>
            <form
              className="mt-4 grid gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                save(new FormData(e.currentTarget));
              }}
            >
              {editor.deleting ? (
                <DialogDescription>
                  {t(`org.consequence_${editor.kind}`, { name: row?.name })}
                </DialogDescription>
              ) : (
                <>
                  <label>
                    {t('org.name')}
                    <Input
                      name="name"
                      defaultValue={row?.name}
                      aria-invalid={!!fieldError}
                      aria-describedby={fieldError ? 'org-error' : undefined}
                    />
                  </label>
                  {editor.kind !== 'folders' && (
                    <label>
                      {t('org.color')}
                      <NativeSelect
                        aria-label={t('org.color')}
                        name="color"
                        defaultValue={color ?? ''}
                      >
                        <option value="">{t('org.noColor')}</option>
                        {color && !Object.values<string>(palette).includes(color) && (
                          <option value={color}>{color}</option>
                        )}
                        {Object.entries(palette).map(([name, value]) => (
                          <option key={value} value={value}>
                            {t(`org.${name as keyof typeof palette}`)}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                  {editor.kind === 'lists' && (
                    <label>
                      {t('org.folder')}
                      <NativeSelect
                        aria-label={t('org.folder')}
                        name="folder"
                        defaultValue={
                          row && 'folderId' in row ? (row.folderId ?? '') : (editor.folderId ?? '')
                        }
                      >
                        <option value="">{t('org.noFolder')}</option>
                        {org.folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                </>
              )}
              {fieldError && (
                <p id="org-error" role="alert">
                  {fieldError}
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  disabled={busy}
                  variant="outline"
                  onClick={() => edit(undefined)}
                >
                  {t('actions.cancel')}
                </Button>
                <Button disabled={busy} variant={editor.deleting ? 'destructive' : 'default'}>
                  {t(editor.deleting ? 'org.delete' : 'detail.save')}
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </nav>
  );
}
