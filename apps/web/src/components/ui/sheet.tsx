import type { ComponentProps } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { cn } from '@/lib/utils';

export const Sheet = Dialog.Root;
export const SheetTitle = Dialog.Title;

export function SheetContent({ className, ...props }: ComponentProps<typeof Dialog.Content>) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay data-slot="sheet-overlay" className="fixed inset-0 z-40 bg-black/50" />
      <Dialog.Content
        data-slot="sheet-content"
        aria-modal="true"
        className={cn(
          'fixed inset-0 z-50 overflow-y-auto bg-card p-5 text-card-foreground shadow-lg',
          className,
        )}
        {...props}
      />
    </Dialog.Portal>
  );
}
