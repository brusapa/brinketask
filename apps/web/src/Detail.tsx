import { TaskParts, type PartsEdit } from './TaskParts';
import { Schedule } from './Schedule';
import { useSchedule } from './useSchedule';
import { Snooze, type SnoozedFirings } from './Snooze';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetTitle, SheetContent } from '@/components/ui/sheet';
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefCallback,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type {
  FolderDto,
  TagDto,
  ListDto,
  Me,
  SnoozePreset,
  TaskDto,
  TaskPriority,
  UpdateTaskInput,
} from '@brinketask/core';

function MoveToList({
  listId,
  lists,
  folders,
  busy,
  move,
}: {
  listId: string;
  lists: ListDto[];
  folders: FolderDto[];
  busy: boolean;
  move: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [chosen, choose] = useState(listId);
  const destination = lists.some((list) => list.id === chosen) ? chosen : listId;
  const option = (list: ListDto) => (
    <option key={list.id} value={list.id}>
      {list.name}
    </option>
  );
  return (
    <div className="mt-4 flex items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium text-muted-foreground">
        {t('org.move')}
        <NativeSelect
          aria-label={t('org.move')}
          disabled={busy}
          value={destination}
          onChange={(e) => choose(e.target.value)}
        >
          {lists.filter((list) => !list.folderId).map(option)}
          {folders.map((folder) => (
            <optgroup key={folder.id} label={folder.name}>
              {lists.filter((list) => list.folderId === folder.id).map(option)}
            </optgroup>
          ))}
        </NativeSelect>
      </label>
      <Button
        variant="outline"
        disabled={busy || destination === listId}
        onClick={() => move(destination)}
      >
        {t('org.confirmMove')}
      </Button>
    </div>
  );
}

export function Detail({
  focusChildRef,
  task,
  changeParts,
  openPart,
  parentTitle,
  folders,
  lists,
  tags,
  move,
  onExpired,
  profile,
  skip,
  snooze,
  snoozedFirings,
  mobile,
  noticeHostRef,
  busy,
  close,
  save,
  remove,
}: {
  task: TaskDto;
  focusChildRef: RefObject<string | undefined>;
  changeParts: PartsEdit;
  openPart: (id: string) => void;
  parentTitle: string | undefined;
  folders: FolderDto[];
  lists: ListDto[];
  tags: TagDto[];
  move: (id: string) => void;
  onExpired: () => void;
  profile: Me;
  skip: () => void;
  snooze: (id: string, preset: SnoozePreset, original: number) => void;
  snoozedFirings: SnoozedFirings;
  mobile: boolean;
  noticeHostRef: RefCallback<HTMLDivElement>;
  busy: boolean;
  close: () => void;
  save: (patch: UpdateTaskInput) => void;
  remove: () => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const editor = useSchedule(task, profile);
  const heading = useRef<HTMLHeadingElement>(null);
  // Crossing the mobile breakpoint moves the form into or out of a portal.
  const draft = useRef<{ key: string; fields: FormData; focus: string | null }>(null);
  const formKey = task.id + ':' + task.version;
  const [tagDraft, setTagDraft] = useState({ key: formKey, ids: task.tagIds });
  if (tagDraft.key !== formKey) setTagDraft({ key: formKey, ids: task.tagIds });
  const attachForm = useCallback(
    (form: HTMLFormElement | null) => {
      if (!form) return;
      if (draft.current?.key === formKey) {
        for (const [name, value] of draft.current.fields) {
          if (typeof value !== 'string') continue;
          const field = form.elements.namedItem(name);
          if (
            field instanceof HTMLInputElement ||
            field instanceof HTMLTextAreaElement ||
            field instanceof HTMLSelectElement
          )
            field.value = value;
        }
      }
      const focus = draft.current?.focus;
      const field = focus && form.elements.namedItem(focus);
      if (field instanceof HTMLElement) field.focus();
      draft.current = null;
      return () => {
        const focused = document.activeElement;
        draft.current = {
          key: formKey,
          fields: new FormData(form),
          focus: focused && form.contains(focused) ? focused.getAttribute('name') : null,
        };
      };
    },
    [formKey],
  );
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [task.id]);
  function focusChildInput() {
    if (focusChildRef.current !== task.id) return false;
    const field = heading.current
      ?.closest('.detail')
      ?.querySelector<HTMLInputElement>('[data-add-child]');
    if (!field) return false;
    field.focus();
    focusChildRef.current = undefined;
    return true;
  }
  useLayoutEffect(() => {
    focusChildInput();
  });
  const Heading = mobile ? SheetTitle : 'h2';
  const content = (
    <>
      <header className="mb-5 flex items-center justify-between">
        <Heading ref={heading} tabIndex={-1}>
          {t('detail.heading')}
        </Heading>
        <Button variant="ghost" size="icon" aria-label={t('detail.close')} onClick={close}>
          <X />
        </Button>
      </header>
      {task.parentId && (
        <Button variant="link" disabled={busy} onClick={() => openPart(task.parentId!)}>
          {t('parts.parent', { name: parentTitle ?? t('parts.parentTask') })}
        </Button>
      )}
      <form
        key={formKey}
        id={formId}
        ref={attachForm}
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const field = (name: string) => {
            const value = data.get(name);
            return typeof value === 'string' ? value : '';
          };
          const title = field('title').trim();
          if (!title) return;
          const schedule = editor.patch();
          if (!schedule) return;
          const patch: UpdateTaskInput = {
            ...schedule,
            version: task.version,
            title,
            description: field('description'),
            priority: Number(data.get('priority')) as TaskPriority,
          };
          const tagIds = tags.filter((tag) => tagDraft.ids.includes(tag.id)).map((tag) => tag.id);
          const visible = task.tagIds.filter((id) => tags.some((tag) => tag.id === id));
          if (tagIds.length !== visible.length || tagIds.some((id) => !visible.includes(id)))
            patch.tagIds = [...tagIds, ...task.tagIds.filter((id) => !visible.includes(id))];
          save(patch);
        }}
      >
        <label>
          {t('detail.title')}
          <Input name="title" required maxLength={500} defaultValue={task.title} />
        </label>
        <label>
          {t('detail.description')}
          <Textarea name="description" rows={3} maxLength={50000} defaultValue={task.description} />
        </label>
        <label>
          {t('detail.priority')}
          <NativeSelect name="priority" defaultValue={task.priority}>
            {([0, 1, 3, 5] as const).map((p) => (
              <option key={p} value={p}>
                {t(`priority.p${p}`)}
              </option>
            ))}
          </NativeSelect>
        </label>
        {tags.length > 0 && (
          <fieldset>
            <legend>{t('org.tags')}</legend>
            {tags.map((tag) => (
              <label key={tag.id} htmlFor={formId + '-tag-' + tag.id} className="min-h-6">
                <span className="flex items-center gap-2">
                  <Checkbox
                    id={formId + '-tag-' + tag.id}
                    checked={tagDraft.ids.includes(tag.id)}
                    onCheckedChange={(checked) =>
                      setTagDraft({
                        key: formKey,
                        ids: checked
                          ? [...tagDraft.ids, tag.id]
                          : tagDraft.ids.filter((id) => id !== tag.id),
                      })
                    }
                  />
                  {tag.name}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <Schedule onExpired={onExpired} editor={editor} task={task} profile={profile} />
      </form>
      <Button className="mt-4 w-full" type="submit" form={formId} aria-disabled={busy}>
        {t('detail.save')}
      </Button>
      {!task.parentId && (
        <MoveToList
          key={task.id + task.listId}
          listId={task.listId}
          lists={lists}
          folders={folders}
          busy={busy}
          move={move}
        />
      )}
      <TaskParts
        profile={profile}
        key={task.id}
        task={task}
        busy={busy}
        change={changeParts}
        open={openPart}
      />
      {task.rrule && (
        <Button
          variant="outline"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) skip();
          }}
        >
          {t('actions.skip')}
        </Button>
      )}
      <Snooze
        task={task}
        profile={profile}
        busy={busy}
        snoozedFirings={snoozedFirings}
        snooze={snooze}
      />
      <Button
        variant="ghost"
        className="mt-5 min-h-6 min-w-6 text-destructive hover:text-destructive"
        disabled={busy}
        onClick={remove}
      >
        {t('detail.delete')}
      </Button>
      {mobile && <div ref={noticeHostRef} />}
    </>
  );
  if (mobile)
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <SheetContent
          className="detail"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest('[data-calendar-open],[data-inline-editing],details[open]')
            )
              event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            if (!focusChildInput() && !document.activeElement?.hasAttribute('data-add-child'))
              heading.current?.focus();
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {content}
        </SheetContent>
      </Sheet>
    );
  return (
    <aside
      className="detail min-w-72 w-[min(31vw,23rem)] border-l bg-card p-6"
      aria-label={t('detail.heading')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      {content}
    </aside>
  );
}
