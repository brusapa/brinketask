import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

export type Notice = { text: string; undo?: () => void; duration: number; error?: boolean };

export function Notices({ notice, dismiss, busy }: {
  notice: Notice | undefined;
  dismiss: (notice: undefined) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const toast = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = toast.current;
    if (!element || !notice?.duration) return;
    let remaining = notice.duration;
    let started: number;
    let timer: ReturnType<typeof setTimeout>;
    let hovering = element.matches(':hover');
    let focused = element.contains(document.activeElement);
    let running = false;
    function sync() {
      if (running) {
        clearTimeout(timer);
        remaining -= performance.now() - started;
      }
      running = !focused && !hovering;
      if (running) {
        started = performance.now();
        timer = setTimeout(() => dismiss(undefined), remaining);
      }
    }
    const enter = () => { hovering = true; sync(); };
    const leave = () => { hovering = false; sync(); };
    const focus = () => { focused = true; sync(); };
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
      clearTimeout(timer);
      element.removeEventListener('mouseenter', enter);
      element.removeEventListener('mouseleave', leave);
      element.removeEventListener('focusin', focus);
      element.removeEventListener('focusout', blur);
    };
  }, [notice, dismiss]);

  const message = notice && (
    <div ref={toast} className="notice">
      {notice.text}
      {notice.undo && <button className="focus-visible:outline-2" disabled={busy} onClick={notice.undo}>{t('shell.undo')}</button>}
      {notice.error && <button onClick={() => dismiss(undefined)}>{t('shell.dismiss')}</button>}
    </div>
  );
  return (
    <div>
      <div role="status">{!notice?.error && message}</div>
      <div role="alert">{notice?.error && message}</div>
    </div>
  );
}
