import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Meta } from '@brinketask/core';
import { fetchMeta } from '@/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type MetaState = { status: 'loading' } | { status: 'ok'; meta: Meta } | { status: 'error' };

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<MetaState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    fetchMeta(controller.signal)
      .then((meta) => setState({ status: 'ok', meta }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      });
    return () => controller.abort();
  }, []);

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle className="text-primary text-2xl">
            <h1>{t('app.name')}</h1>
          </CardTitle>
          <CardDescription>{t('app.tagline')}</CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground text-sm" role="status">
            {state.status === 'loading' && t('meta.loading')}
            {state.status === 'ok' && t('meta.version', { version: state.meta.version })}
            {state.status === 'error' && t('meta.error')}
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
