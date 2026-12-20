import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type MenuItem = {
  label: string;
  action?: () => void;
  children?: MenuItem[];
  checked?: boolean;
  keepOpen?: boolean;
  danger?: boolean;
  disabled?: boolean;
};
export type MenuAnchor = { trigger: HTMLElement; x: number; y: number };

export function ActionMenu({
  anchor,
  items,
  label,
  close,
}: {
  anchor: MenuAnchor;
  items: MenuItem[];
  label: string;
  close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [stack, setStack] = useState<MenuItem[]>([]);
  const current = stack.at(-1);
  const returnIndex = useRef(0);
  useLayoutEffect(() => {
    const menu = panel.current!;
    menu.showPopover?.();
    function place() {
      menu.style.left = Math.max(0, Math.min(anchor.x, innerWidth - menu.offsetWidth)) + 'px';
      menu.style.top = Math.max(0, Math.min(anchor.y, innerHeight - menu.offsetHeight)) + 'px';
    }
    place();
    const buttons = menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    (buttons[returnIndex.current] ?? buttons[0])?.focus();
    returnIndex.current = 0;
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, current]);
  useLayoutEffect(() => {
    function outside(e: PointerEvent) {
      if (e.target instanceof Node && !panel.current?.contains(e.target)) close();
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [close]);
  function dismiss() {
    close();
    anchor.trigger.focus();
  }
  return createPortal(
    <div
      popover={typeof HTMLElement.prototype.showPopover === 'function' ? 'manual' : undefined}
      role="menu"
      aria-label={current?.label ?? label}
      ref={panel}
      className="fixed right-auto bottom-auto z-50 m-0 grid max-h-dvh max-w-full min-w-40 overflow-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-lg"
      onKeyDown={(e) => {
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
        );
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if ((e.key === 'ArrowLeft' || e.key === 'Escape') && current) {
          const parent = stack.at(-2)?.children ?? items;
          returnIndex.current = parent
            .filter((i) => !i.disabled)
            .findIndex((i) => i.label === current.label);
          setStack(stack.slice(0, -1));
        } else if (e.key === 'Escape' || e.key === 'Tab') dismiss();
        else if (e.key === 'ArrowRight' && buttons[index]?.hasAttribute('aria-haspopup'))
          buttons[index]?.click();
        else if (['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? buttons.length - 1
                : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {(current?.children ?? items).map((item, i) => (
        <button
          key={i}
          tabIndex={-1}
          role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
          aria-checked={item.checked}
          aria-haspopup={item.children ? 'menu' : undefined}
          disabled={item.disabled}
          className={
            'min-h-8 rounded px-2 text-start hover:bg-accent focus:bg-accent disabled:opacity-50 ' +
            (item.danger ? 'text-destructive' : '')
          }
          onClick={() => {
            if (item.children) setStack([...stack, item]);
            else {
              anchor.trigger.focus();
              if (!item.keepOpen) close();
              item.action?.();
            }
          }}
        >
          {item.label}
          {item.checked && <span aria-hidden="true"> ✓</span>}
          {item.children && <span aria-hidden="true"> ›</span>}
        </button>
      ))}
    </div>,
    anchor.trigger.closest('[role=dialog]') ?? document.body,
  );
}
