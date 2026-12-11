import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { TaskDto, TaskPriority, UpdateTaskInput } from '@brinketask/core';

export function Detail({
  task,
  busy,
  close,
  save,
  remove,
}: {
  task: TaskDto;
  busy: boolean;
  close: () => void;
  save: (patch: UpdateTaskInput) => void;
  remove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  const replacedField = useRef<string | null>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [task.id]);
  return (
    <aside className="detail" aria-label={t('detail.heading')} onKeyDown={(e) => {
      if (e.key === 'Escape') close();
    }}>
      <header>
        <h2 ref={heading} tabIndex={-1}>
          {t('detail.heading')}
        </h2>
        <button aria-label={t('detail.close')} onClick={close}>
          <X />
        </button>
      </header>
      <form
        key={task.id + ':' + task.version}
        id="edit-task"
        ref={(form) => {
          if (!form) return;
          const previous = replacedField.current && form.elements.namedItem(replacedField.current);
          if (previous instanceof HTMLElement) previous.focus();
          replacedField.current = null;
          return () => {
            const focused = document.activeElement;
            if (focused && form.contains(focused)) replacedField.current = focused.getAttribute('name');
          };
        }}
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
          <input name="title" required maxLength={500} defaultValue={task.title} />
        </label>
        <label>
          {t('detail.description')}
          <textarea name="description" rows={3} maxLength={50000} defaultValue={task.description} />
        </label>
        <label>
          {t('detail.priority')}
          <select name="priority" defaultValue={task.priority}>
            {([0, 1, 3, 5] as const).map((p) => (
              <option key={p} value={p}>
                {t(`priority.p${p}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('detail.date')}
          <input type="date" name="dueDate" defaultValue={task.dueDate ?? ''} />
        </label>
      </form>
        <button className="primary" form="edit-task" aria-disabled={busy}>
          {t('detail.save')}
        </button>
      {task.subtasks.length > 0 && (
        <section>
          <h2>{t('detail.subtasks')}</h2>
          {task.subtasks.map((r) => (
            <p key={r.id}>
              <input type="checkbox" disabled aria-label={r.title} checked={r.status === 'completed'} /> {r.title}
            </p>
          ))}
        </section>
      )}
      {task.checklist.length > 0 && (
        <section>
          <h2>{t('detail.checklist')}</h2>
          {task.checklist.map((r) => (
            <p key={r.id}>
              <input type="checkbox" disabled aria-label={r.text} checked={r.checked} /> {r.text}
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
              {r.atTime && Temporal.PlainTime.from(r.atTime).toLocaleString(i18n.language, { timeStyle: 'short' })}
            </p>
          ))}
        </section>
      )}
      <button className="delete" disabled={busy} onClick={remove}>
        {t('detail.delete')}
      </button>
    </aside>
  );
}
