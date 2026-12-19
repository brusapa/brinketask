import shell from '../index.html?raw';
import axe from 'axe-core';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { initI18n } from './i18n';
import { auditResponse } from './audit-fixture.test-data';
import { reportFixture } from './notification-report.test-data';

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('dark');
  history.replaceState(null, '', '/');
});

async function audit() {
  const { violations } = await axe.run(document, {
    rules: { 'color-contrast': { enabled: false } },
  });
  expect(
    violations
      .filter((v) => v.impact === 'critical' || v.impact === 'serious')
      .map((v) => [v.id, v.nodes.map((n) => n.target)]),
  ).toEqual([]);
}

for (const theme of ['light', 'dark']) {
  it.each([
    ['Inbox', 'Review draft'],
    ['Search tasks', 'Proofread draft'],
    ['Today', 'Overdue'],
    ['Tomorrow', 'Tomorrow draft'],
    ['Next 7 Days', 'Thursday, 01/01/2026'],
    ['Completed', 'Finished draft'],
    ['Roadmap', 'Review draft'],
    ['Planning', 'Planning'],
    ['Settings', 'Notifications'],
    ['detail', 'Add reminder'],
    ['Create list', 'Name'],
    ['Create tag', 'Name'],
    ['Create folder', 'Name'],
    ['empty', 'No open tasks in this list.'],
    ['error', 'Try again'],
  ])(
    `${theme} %s`,
    async (view, marker) => {
      vi.stubGlobal('matchMedia', () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      vi.stubGlobal(
        'ResizeObserver',
        class {
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      vi.stubGlobal('fetch', (path: string) =>
        Promise.resolve(
          path.startsWith('/api/v1/notifications/report?')
            ? Response.json(reportFixture)
            : auditResponse(path.split('?')[0]!, view),
        ),
      );
      document.documentElement.classList.toggle('dark', theme === 'dark');
      document.title = new DOMParser().parseFromString(shell, 'text/html').title;
      render(
        <I18nextProvider i18n={await initI18n()}>
          <App />
        </I18nextProvider>,
      );
      if (!['empty', 'error', 'Inbox'].includes(view)) {
        await screen.findByText('Second draft');
        fireEvent.click(
          view === 'detail'
            ? screen.getByText('Review draft')
            : screen.getByRole('button', { name: view }),
        );
      }
      if (view === 'Search tasks')
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'draft' } });
      if (view === 'Planning')
        await screen.findByRole('checkbox', { name: 'Complete Review draft' });
      else if (view === 'Tomorrow')
        await screen.findByRole('checkbox', { name: 'Complete Tomorrow draft' });
      else if (view === 'Next 7 Days') await screen.findByRole('heading', { name: marker });
      else await screen.findByText(marker, { exact: true });
      if (view === 'Inbox') {
        fireEvent.change(screen.getByLabelText('Add a task…'), {
          target: { value: 'Plan #planning ^roadmap !high tomorrow' },
        });
        expect(screen.getByRole('button', { name: 'Remove tag Planning' })).toBeVisible();
      }
      if (view === 'Settings') {
        const about = screen.getByRole('region', { name: 'About' });
        const link = screen.getByRole('link', { name: 'Source code' });
        expect(about).toContainElement(link);
        expect(link).toHaveAttribute('href', 'https://github.com/brusapa/brinketask');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(link).toHaveAttribute('target', '_blank');
        fireEvent.click(screen.getByRole('button', { name: 'Report' }));
        await screen.findByRole('table', { name: 'Daily notification activity' });
      }
      await audit();
    },
    15000,
  );
}
