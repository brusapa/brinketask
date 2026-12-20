import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ActionMenu, type MenuItem } from './ActionMenu';

it('keeps an empty submenu keyboard-accessible and resolves updates to items and anchor', () => {
  const close = vi.fn();
  const trigger = document.createElement('button');
  document.body.append(trigger);
  const anchor = { trigger, x: 0, y: 0 };
  const makeItems = (action: () => void, disabled: boolean): MenuItem[] => [
    { key: 'lists', label: 'Lists', children: [{ label: 'Inbox', disabled, action }] },
  ];
  const pending = vi.fn();
  const saved = vi.fn();
  const props = { anchor, close, label: 'Actions', items: makeItems(pending, true) };
  const menu = render(<ActionMenu {...props} />);
  const open = () => fireEvent.click(screen.getByRole('menuitem', { name: 'Lists' }));
  try {
    for (const back of ['ArrowLeft', 'Escape', 'Tab']) {
      open();
      const panel = screen.getByRole('menu', { name: 'Lists' });
      expect(panel).toHaveFocus();
      for (const key of ['Home', 'End', 'ArrowDown', 'ArrowUp']) {
        fireEvent.keyDown(panel, { key });
        expect(panel).toHaveFocus();
      }
      fireEvent.keyDown(panel, { key: back });
      if (back === 'Tab') {
        expect(close).toHaveBeenCalledOnce();
        expect(trigger).toHaveFocus();
      } else expect(screen.getByRole('menuitem', { name: 'Lists' })).toHaveFocus();
    }
    menu.rerender(<ActionMenu {...props} items={makeItems(saved, false)} />);
    const inbox = screen.getByRole('menuitem', { name: 'Inbox' });
    expect(inbox).toHaveFocus();
    fireEvent.click(inbox);
    expect(saved).toHaveBeenCalledOnce();
    expect(pending).not.toHaveBeenCalled();
    menu.rerender(<ActionMenu {...props} anchor={{ ...anchor, x: 20 }} />);
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Lists' })).toHaveFocus();
  } finally {
    trigger.remove();
  }
});
