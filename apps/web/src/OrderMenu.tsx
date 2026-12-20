import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Ellipsis } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function OrderMenu({
  name,
  index,
  count,
  enabled,
  move,
  children,
}: {
  name: string;
  index: number;
  count: number;
  enabled: boolean;
  move: (from: number, to: number, focus?: HTMLElement) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details
      className="relative"
      name="task-order-options"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && e.currentTarget.open) {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}
    >
      <summary
        className="grid size-8 cursor-pointer place-items-center"
        aria-label={t('org.options', { name })}
      >
        <Ellipsis />
      </summary>
      {open && (
        <div className="absolute right-0 z-10 grid w-max rounded border bg-popover p-1 shadow">
          {[-1, 1].map((delta) => (
            <Button
              variant="ghost"
              key={delta}
              disabled={!enabled || index + delta < 0 || index + delta >= count}
              onClick={(e) => {
                const menu = e.currentTarget.closest('details')!;
                menu.open = false;
                const summary = menu.querySelector('summary')!;
                summary.focus();
                move(index, index + delta, summary);
              }}
            >
              {t(delta < 0 ? 'org.up' : 'org.down')}
            </Button>
          ))}
          {children}
        </div>
      )}
    </details>
  );
}
