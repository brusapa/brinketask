import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { Sheet, SheetTitle, SheetContent } from '@/components/ui/sheet';
import { useCallback, useLayoutEffect, useRef, type RefCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { TaskDto, TaskPriority, UpdateTaskInput } from '@brinketask/core';

export function Detail({
  task,
  mobile,
  noticeHostRef,
  busy,
  close,
  save,
  remove,
}: {
  task: TaskDto;
  mobile: boolean;
  noticeHostRef: RefCallback<HTMLDivElement>;
  busy: boolean;
  close: () => void;
  save: (patch: UpdateTaskInput) => void;
  remove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  // Crossing the mobile breakpoint moves the form into or out of a portal.
  const draft = useRef<{ key: string; fields: FormData; focus: string | null }>(null);
  const formKey = task.id + ':' + task.version;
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
      <form
        key={formKey}
        id="edit-task"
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
          const dueDate = field('dueDate') || null;
          const patch: UpdateTaskInput = {
            version: task.version,
            title,
            description: field('description'),
            priority: Number(data.get('priority')) as TaskPriority,
          };
          if (dueDate !== task.dueDate) {
            patch.dueDate = dueDate;
            if (!dueDate) Object.assign(patch, { dateKind: 'none', dueTime: null, timeZone: null });
            else if (task.dateKind === 'none') patch.dateKind = 'allday';
          }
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
        <label>
          {t('detail.date')}
          <Input type="date" name="dueDate" defaultValue={task.dueDate ?? ''} />
        </label>
      </form>
      <Button className="mt-4 w-full" type="submit" form="edit-task" aria-disabled={busy}>
        {t('detail.save')}
      </Button>
      {task.subtasks.length > 0 && (
        <section>
          <h2>{t('detail.subtasks')}</h2>
          {task.subtasks.map((r) => (
            <p className="flex items-center gap-2" key={r.id}>
              <Checkbox disabled aria-label={r.title} checked={r.status === 'completed'} />{' '}
              {r.title}
            </p>
          ))}
        </section>
      )}
      {task.checklist.length > 0 && (
        <section>
          <h2>{t('detail.checklist')}</h2>
          {task.checklist.map((r) => (
            <p className="flex items-center gap-2" key={r.id}>
              <Checkbox disabled aria-label={r.text} checked={r.checked} /> {r.text}
            </p>
          ))}
        </section>
      )}
      {task.rrule && (
        <section>
          <h2>{t('detail.recurrence')}</h2>
          <p>{t('detail.repeats')}</p>
        </section>
      )}
      {task.reminders.length > 0 && (
        <section>
          <h2>{t('detail.reminders')}</h2>
          {task.reminders.map((r) => (
            <p key={r.id}>
              {r.kind === 'offset'
                ? t('detail.minutes', { count: r.offsetMinutes ?? 0 })
                : t('detail.days', { count: r.daysBefore ?? 0 })}{' '}
              {r.atTime &&
                Temporal.PlainTime.from(r.atTime).toLocaleString(i18n.language, {
                  timeStyle: 'short',
                })}
            </p>
          ))}
        </section>
      )}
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
          onOpenAutoFocus={(event) => {
            event.preventDefault();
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
      className="detail w-[min(31vw,23rem)] border-l bg-card p-6"
      aria-label={t('detail.heading')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      {content}
    </aside>
  );
}
