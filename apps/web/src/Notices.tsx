import { Button } from '@/components/ui/button';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

export type Notice = { text: string; undo?: () => void; duration: number; error?: boolean };

export function Notices({
  notice,
  host,
  dismiss,
  busy,
}: {
  notice: Notice | undefined;
  host: HTMLElement | null;
  dismiss: (notice: undefined) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const toast = useRef<HTMLDivElement>(null);

  const remaining = useRef(0);
  useEffect(() => {
    remaining.current = notice?.duration ?? 0;
  }, [notice]);

  useEffect(() => {
    const element = toast.current;
    if (!element || !notice?.duration) return;
    let started: number;
    let timer: ReturnType<typeof setTimeout>;
    let hovering = element.matches(':hover');
    let focused = element.contains(document.activeElement);
    let running = false;
    function sync() {
      if (running) {
        clearTimeout(timer);
        remaining.current -= performance.now() - started;
      }
      running = !focused && !hovering;
      if (running) {
        started = performance.now();
        timer = setTimeout(() => dismiss(undefined), remaining.current);
      }
    }
    const enter = () => {
      hovering = true;
      sync();
    };
    const leave = () => {
      hovering = false;
      sync();
    };
    const focus = () => {
      focused = true;
      sync();
    };
    const blur = (event: FocusEvent) => {
      focused = event.relatedTarget instanceof Node && element.contains(event.relatedTarget);
      sync();
    };
    sync();
    element.addEventListener('mouseenter', enter);
    element.addEventListener('mouseleave', leave);
    element.addEventListener('focusin', focus);
    element.addEventListener('focusout', blur);
    return () => {
      if (running) remaining.current -= performance.now() - started;
      clearTimeout(timer);
      element.removeEventListener('mouseenter', enter);
      element.removeEventListener('mouseleave', leave);
      element.removeEventListener('focusin', focus);
      element.removeEventListener('focusout', blur);
    };
  }, [notice, dismiss, host]);

  const message = notice && (
    <div ref={toast} className="notice">
      {notice.text}
      {notice.undo && (
        <Button
          variant="link"
          className="ml-2 px-2 text-inherit focus-visible:outline-2"
          disabled={busy}
          onClick={notice.undo}
        >
          {t('shell.undo')}
        </Button>
      )}
      {(notice.error || notice.undo) && (
        <Button
          variant="link"
          className="ml-2 px-2 text-inherit"
          onClick={() => dismiss(undefined)}
        >
          {t('shell.dismiss')}
        </Button>
      )}
    </div>
  );
  const regions = (visible: boolean) => (
    <div>
      <div role="status">{visible && !notice?.error && message}</div>
      <div role="alert">{visible && notice?.error && message}</div>
    </div>
  );
  return (
    <>
      {regions(!host)}
      {host && createPortal(regions(true), host)}
    </>
  );
}
