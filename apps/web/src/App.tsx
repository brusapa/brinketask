import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Me } from '@brinketask/core';
import { Workspace } from './Workspace';
import { fetchMe, loginUrl, logout } from '@/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type SessionState =
  | { status: 'loading' }
  | { status: 'signedIn'; me: Me }
  | { status: 'signedOut' }
  | { status: 'error' };

const buttonClass =
  'inline-flex h-9 items-center justify-center rounded-md px-4 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50';

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  const [signingOut, setSigningOut] = useState(false);
  const [signOutFailed, setSignOutFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchMe(controller.signal)
      .then((me) => setState(me ? { status: 'signedIn', me } : { status: 'signedOut' }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      });
    return () => controller.abort();
  }, []);

  const signOut = () => {
    setSigningOut(true);
    setSignOutFailed(false);
    logout()
      .then(() => setState({ status: 'signedOut' }))
      .catch(() => setSignOutFailed(true))
      .finally(() => setSigningOut(false));
  };

  const expire = useCallback(() => setState({ status: 'signedOut' }), []);

  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (state.status === 'signedIn')
    return (
      <Workspace
        onExpired={expire}
        account={
          <>
            <p className="text-sm" data-testid="signed-in-as">
              {t('session.signedInAs', {
                name: state.me.displayName ?? state.me.email ?? t('session.unnamed'),
              })}
            </p>
            <button
              type="button"
              className={`${buttonClass} border bg-secondary text-secondary-foreground`}
              onClick={signOut}
              disabled={signingOut}
            >
              {t('session.signOut')}
            </button>
            {signOutFailed && (
              <p className="text-destructive text-sm" role="alert">
                {t('session.signOutError')}
              </p>
            )}
          </>
        }
      />
    );
  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-primary text-2xl">
            <h1>{t('app.name')}</h1>
          </CardTitle>
          <CardDescription>{t('app.tagline')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {state.status === 'loading' && (
            <p className="text-muted-foreground text-sm" role="status">
              {t('session.loading')}
            </p>
          )}
          {state.status === 'error' && (
            <p className="text-destructive text-sm" role="alert">
              {t('session.error')}
            </p>
          )}
          {state.status === 'signedOut' && (
            <>
              <p className="text-sm">{t('session.signInPrompt')}</p>
              <a
                className={`${buttonClass} bg-primary text-primary-foreground`}
                href={loginUrl(here)}
              >
                {t('session.signIn')}
              </a>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
