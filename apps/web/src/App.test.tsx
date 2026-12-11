import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { version } from '@brinketask/core';
import { App } from './App';
import { initI18n } from './i18n';

afterEach(() => {
  vi.unstubAllGlobals();
});

async function renderApp() {
  const i18n = await initI18n();
  render(
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>,
  );
}

describe('App', () => {
  it('shows the server version from /api/v1/meta', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ name: 'BrinkeTask', version })));
    vi.stubGlobal('fetch', fetchMock);

    await renderApp();

    expect(screen.getByRole('heading', { name: 'BrinkeTask' })).toBeInTheDocument();
    expect(await screen.findByText(`Version ${version}`)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/meta', expect.anything());
  });

  it('shows an error when the server is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );

    await renderApp();

    expect(await screen.findByText('Could not reach the server.')).toBeInTheDocument();
  });
});
