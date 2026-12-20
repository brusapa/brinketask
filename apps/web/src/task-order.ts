import { createContext, useRef, useState, type HTMLAttributes } from 'react';
import { generateNKeysBetween, type ListDto } from '@brinketask/core';
export function canMoveToList(
  rows: { parentId: string | null; listId: string }[],
  destination: ListDto,
) {
  return rows.every((row) => !row.parentId) && rows.some((row) => row.listId !== destination.id);
}

export type SidebarDrag = { accepts: (list: ListDto) => boolean; move: (list: ListDto) => void };
export const TaskDrag = createContext<{ current: SidebarDrag | null }>({ current: null });

type Ordered = { id: string; sortKey: string };
type KeyChange<T> = { row: T; sortKey: string };
export function reorderPlan<T extends Ordered>(
  rows: T[],
  from: number,
  to: number,
): KeyChange<T>[] {
  if (from < 0 || from >= rows.length || from === to || to < 0 || to >= rows.length) return [];
  const rest = rows.filter((_, i) => i !== from);
  const right = rest[to]?.sortKey ?? null;
  // Concurrent inserts can share a key. Spread just the preceding tied siblings,
  // preserving their relative order even if a later versioned write conflicts.
  let start = to;
  while (start > 0 && rest[start - 1]!.sortKey === right) start--;
  const changed = [...rest.slice(start, to), rows[from]!];
  const keys = generateNKeysBetween(rest[start - 1]?.sortKey ?? null, right, changed.length);
  return changed.map((row, i) => ({ row, sortKey: keys[i]! }));
}

export function useTaskOrder<T extends Ordered>(
  rows: T[],
  enabled: boolean,
  save: (changes: KeyChange<T>[], row: T, to: number, focus?: HTMLElement) => void,
) {
  const source = useRef<string | null>(null);
  const [line, setLine] = useState<{ id: string; slot: number }>();
  function move(from: number, to: number, focus?: HTMLElement) {
    if (!enabled) return;
    const changes = reorderPlan(rows, from, to);
    if (changes.length) save(changes, rows[from]!, to, focus);
  }
  function props(
    id: string,
    index: number,
    sidebar?: { start: () => boolean; end: () => void },
  ): HTMLAttributes<HTMLElement> {
    function position(event: React.DragEvent<HTMLElement>) {
      const rect = event.currentTarget.getBoundingClientRect();
      const slot = index + Number(event.clientY >= rect.top + rect.height / 2);
      const from = rows.findIndex((row) => row.id === source.current);
      return { slot, from, to: slot - Number(from < slot) };
    }
    return {
      draggable: enabled || !!sidebar,
      style:
        line?.id === id
          ? {
              boxShadow:
                line.slot === index ? 'inset 0 2px var(--primary)' : 'inset 0 -2px var(--primary)',
            }
          : undefined,
      onContextMenu(event) {
        if (event.target instanceof Element && event.target.closest('input,textarea,select'))
          return;
        const menu = event.currentTarget.querySelector('details[name="task-order-options"]');
        if (menu instanceof HTMLDetailsElement) {
          event.preventDefault();
          menu.open = true;
          menu.querySelector('summary')?.focus();
        }
      },
      onDragStart(event) {
        const single = sidebar?.start() ?? true;
        source.current = enabled && single ? id : null;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', id);
      },
      onDragOver(event) {
        const { slot, from, to } = position(event);
        if (!enabled || from < 0 || from === to) {
          setLine(undefined);
          return;
        }
        event.preventDefault();
        setLine((current) =>
          current?.id === id && current.slot === slot ? current : { id, slot },
        );
      },
      onDragLeave(event) {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setLine((current) => (current?.id === id ? undefined : current));
      },
      onDrop(event) {
        const { from, to } = position(event);
        if (from >= 0) {
          event.preventDefault();
          move(from, to);
        }
        setLine(undefined);
      },
      onDragEnd() {
        source.current = null;
        setLine(undefined);
        sidebar?.end();
      },
      onKeyDown(event) {
        if (
          !enabled ||
          !event.altKey ||
          !['ArrowUp', 'ArrowDown'].includes(event.key) ||
          (event.target instanceof Element && event.target.closest('input,textarea,select'))
        )
          return;
        event.preventDefault();
        const target = event.target;
        const focus =
          target instanceof HTMLElement
            ? (target.closest('details')?.querySelector('summary') ?? target)
            : undefined;
        move(index, index + (event.key === 'ArrowUp' ? -1 : 1), focus);
      },
    };
  }
  return { props, move };
}
