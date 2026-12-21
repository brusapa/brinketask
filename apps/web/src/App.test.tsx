import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

const alice = {
  id: '0193b5a0-0000-7000-8000-000000000001',
  displayName: 'Alice Test',
  email: 'alice@example.com',
  timeZone: 'Europe/Madrid',
  locale: 'en',
  weekStart: 1,
  dateFormat: 'dd/MM/yyyy' as const,
  timeFormat24h: true,
  defaultAlldayReminderTime: '06:00',
  theme: 'system' as const,
  version: 1,
};

function mockSignedIn(
  profile: Omit<typeof alice, 'displayName'> & { displayName: string | null } = alice,
) {
  const fetchMock = vi.fn((path: string) => {
    if (path === '/api/v1/me') return Promise.resolve(Response.json(profile));
    if (path === '/api/v1/folders') return Promise.resolve(Response.json({ folders: [] }));
    if (path === '/api/v1/tags') return Promise.resolve(Response.json({ tags: [] }));
    if (path === '/api/v1/lists') return Promise.resolve(Response.json({ lists: [] }));
    if (path === '/auth/logout') return Promise.resolve(new Response(null, { status: 204 }));
    throw new Error('Unexpected request');
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('App', () => {
  it('shows a Sign in link to /auth/login without a session', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ error: 'unauthenticated' }, { status: 401 })),
    );
    vi.stubGlobal('fetch', fetchMock);

    await renderApp();

    expect(screen.getByRole('heading', { name: 'BrinkeTask' })).toBeInTheDocument();
    const signIn = await screen.findByRole('link', { name: 'Sign in' });
    expect(signIn).toHaveAttribute('href', '/auth/login');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/me', expect.anything());
  });

  it('shows the display name and signs out', async () => {
    const fetchMock = mockSignedIn();

    await renderApp();

    expect(await screen.findByText('Signed in as Alice Test')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      '/auth/logout',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('falls back to the email when there is no display name', async () => {
    mockSignedIn({ ...alice, displayName: null });
    await renderApp();
    expect(await screen.findByText('Signed in as alice@example.com')).toBeInTheDocument();
  });

  it('accepts a server-returned timeZone string without browser ICU re-validation', async () => {
    mockSignedIn({ ...alice, timeZone: 'Future/New_Zone' });
    await renderApp();
    expect(await screen.findByText('Signed in as Alice Test')).toBeInTheDocument();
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
