import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrganizationNav } from './OrganizationNav';
import { initI18n } from './i18n';
import { loadOrganization, type Organization } from './api/org';

const id = (n: number) => '0193b5a0-0000-7000-8000-' + String(n).padStart(12, '0');
const row = (name: string, n: number) => ({
  id: id(n),
  name,
  sortKey: 'a' + n,
  version: 4,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});
const org: Organization = {
  lists: ['Inbox', 'Ideas', 'Reading', 'Travel'].map((name, n) => ({
    ...row(name, n),
    kind: n ? 'normal' : 'inbox',
    color: null,
    folderId: null,
  })),
  folders: ['Projects', 'Archive', 'Work'].map((name, n) => row(name, n + 4)),
  tags: [{ ...row('Next', 7), color: null }],
};
const fetcher = vi.fn<typeof fetch>();
const tasksChanged = vi.fn();
function Harness({
  initial,
  observe,
}: {
  initial: Organization;
  observe: (next: Organization) => void;
}) {
  const [data, changed] = useState(initial);
  function update(next: Organization) {
    observe(next);
    changed(next);
  }
  return (
    <OrganizationNav
      tasksChanged={tasksChanged}
      reload={async () => update(await loadOrganization())}
      org={data}
      changed={update}
      expired={vi.fn()}
      active={id(0)}
      selectView={vi.fn()}
      select={vi.fn()}
    />
  );
}
async function mount(initial = org, observe = vi.fn<(next: Organization) => void>()) {
  render(
    <I18nextProvider i18n={await initI18n()}>
      <Harness initial={initial} observe={observe} />
    </I18nextProvider>,
  );
}
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(1767225600000);
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetcher.mockReset();
  tasksChanged.mockClear();
});
const button = (name: string) => screen.getByRole('button', { name });
function action(name: string, label: string) {
  const summary = screen.getByLabelText('Options for ' + name);
  fireEvent.click(summary);
  fireEvent.click(within(summary.closest('details')!).getByRole('button', { name: label }));
}
function calls() {
  return fetcher.mock.calls.map(([url, init]) => [
    url,
    init?.method,
    init?.body ? (JSON.parse(init.body as string) as unknown) : undefined,
  ]);
}
function reload(data = org) {
  for (const key of ['lists', 'folders', 'tags'] as const)
    fetcher.mockResolvedValueOnce(Response.json({ [key]: data[key] }));
}
const reads = ['lists', 'folders', 'tags'].map((k) => ['/api/v1/' + k, 'GET', undefined]);
it.each(['folders', 'lists', 'tags'] as const)(
  'creates, edits and deletes %s with exact versioned requests',
  async (kind) => {
    await mount();
    const noun = kind.slice(0, -1);
    const existing = org[kind][kind === 'lists' ? 1 : 0]!;
    const fields = {
      name: 'Updated',
      ...(kind !== 'folders' && { color: '#2563eb' }),
      ...(kind === 'lists' && { folderId: id(4) }),
    };
    const url = '/api/v1/' + kind;
    const expected: unknown[][] = [];
    for (const op of ['create', 'edit', 'delete']) {
      if (op === 'create') fireEvent.click(button('Create ' + noun));
      else action(existing.name, op === 'edit' ? 'Edit' : 'Delete');
      const dialog = within(screen.getByRole('dialog'));
      if (op === 'delete') {
        const consequence = {
          folders: 'Its lists stay without a folder.',
          lists: 'Its tasks are deleted and their reminders are cancelled.',
          tags: 'It will be removed from every task.',
        }[kind];
        expect(screen.getByRole('dialog')).toHaveAccessibleDescription(
          'Delete “' + existing.name + '”? ' + consequence,
        );
        expect(dialog.getByRole('button', { name: 'Delete' })).toHaveAttribute(
          'data-variant',
          'destructive',
        );
      } else {
        if (kind !== 'folders')
          expect(dialog.getByRole('option', { name: 'No color' })).toHaveValue('');
        if (kind === 'lists')
          expect(dialog.getByRole('option', { name: 'No folder' })).toHaveValue('');
        fireEvent.change(dialog.getByLabelText('Name'), { target: { value: ' Updated ' } });
        if (kind !== 'folders')
          fireEvent.change(dialog.getByLabelText('Color', { exact: true }), {
            target: { value: '#2563eb' },
          });
        if (kind === 'lists')
          fireEvent.change(dialog.getByLabelText('Folder', { exact: true }), {
            target: { value: id(4) },
          });
      }
      fetcher.mockResolvedValueOnce(
        Response.json(op === 'delete' ? { ...existing, deletedAt: '2026-01-01' } : existing),
      );
      reload();
      fireEvent.click(
        dialog.getByRole('button', { name: op === 'delete' ? 'Delete' : 'Save changes' }),
      );
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expected.push(
        op === 'create'
          ? [url, 'POST', { id: expect.stringMatching(/^019b76da-a800-7/) as unknown, ...fields }]
          : [
              url + '/' + existing.id,
              op === 'edit' ? 'PATCH' : 'DELETE',
              { version: 4, ...(op === 'edit' && fields) },
            ],
        ...reads,
      );
      expect(calls()).toEqual(expected);
      expect(tasksChanged).toHaveBeenCalledTimes(
        kind === 'lists' && op !== 'create'
          ? op === 'edit'
            ? 1
            : 2
          : Number(kind === 'tags' && op === 'delete'),
      );
    }
    expect(screen.queryByLabelText('Options for Inbox')).toBeNull();
    expect(button('Inbox')).toHaveAttribute('aria-current', 'page');
  },
);
it('validates names, retains the create ID on retry and reports a duplicate inline', async () => {
  await mount();
  const trigger = button('Create tag');
  fireEvent.click(trigger);
  const name = screen.getByLabelText('Name');
  expect(name).toHaveFocus();
  fireEvent.change(name, { target: { value: ' ' } });
  fireEvent.click(button('Save changes'));
  expect(screen.getByRole('alert')).toHaveTextContent('between 1 and 100');
  expect(fetcher).toHaveBeenCalledTimes(0);
  fireEvent.change(name, { target: { value: 'Next' } });
  fetcher.mockRejectedValueOnce(new TypeError('Network failure'));
  fireEvent.click(button('Save changes'));
  await screen.findByText('The request failed. Please try again.');
  fetcher.mockResolvedValueOnce(Response.json({ error: 'tag_name_conflict' }, { status: 409 }));
  fireEvent.click(button('Save changes'));
  await screen.findByText('A tag with this name already exists.');
  expect(name).toHaveAttribute('aria-invalid', 'true');
  expect(calls()).toHaveLength(2);
  expect(calls()[1]).toEqual(calls()[0]);
  fireEvent.keyDown(name, { key: 'Escape' });
  await waitFor(() => expect(trigger).toHaveFocus());
});
it.each([
  ['lists', 'Travel', 'Ideas', 'Reading'],
  ['folders', 'Work', 'Projects', 'Archive'],
] as const)(
  'reorders %s once between neighbours and rolls back a conflict',
  async (kind, last, first, middle) => {
    await mount();
    const siblings = org[kind];
    const pending = Promise.withResolvers<Response>();
    fetcher.mockReturnValueOnce(pending.promise);
    action(last, 'Move up');
    const before = (a: string, b: string) =>
      Boolean(button(a).compareDocumentPosition(button(b)) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(first, last) && before(last, middle)).toBe(true);
    const key = (JSON.parse(fetcher.mock.calls[0]![1]!.body as string) as { sortKey: string })
      .sortKey;
    expect(
      key > siblings.find((r) => r.name === first)!.sortKey &&
        key < siblings.find((r) => r.name === middle)!.sortKey,
    ).toBe(true);
    reload();
    pending.resolve(Response.json({ error: 'version_conflict' }, { status: 409 }));
    await screen.findByText('This item changed elsewhere. The latest version has been loaded.');
    expect(before(middle, last)).toBe(true);
    expect(calls()).toEqual([
      ['/api/v1/' + kind + '/' + siblings.at(-1)!.id, 'PATCH', { version: 4, sortKey: key }],
      ...reads,
    ]);
  },
);

it('dismisses options on Escape, outside pointer-down and focus leaving the menu', async () => {
  await mount();
  const summary = screen.getByLabelText('Options for Reading');
  const menu = summary.closest('details')!;
  const edit = within(menu).getByRole('button', { name: 'Edit', hidden: true });
  fireEvent.click(summary);
  edit.focus();
  fireEvent.keyDown(edit, { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(summary).toHaveFocus();
  fireEvent.click(summary);
  fireEvent.pointerDown(edit);
  expect(menu.open).toBe(true);
  fireEvent.pointerDown(document.body);
  expect(menu.open).toBe(false);
  fireEvent.click(summary);
  summary.focus();
  edit.focus();
  expect(menu.open).toBe(true);
  button('Inbox').focus();
  expect(menu.open).toBe(false);
  expect(calls()).toEqual([]);
});

it.each([
  ['Move up', 1],
  ['Move down', 3],
] as const)('keeps focus on the moved summary after %s', async (label, index) => {
  await mount();
  const reading = org.lists[2]!;
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  action(reading.name, label);
  const summary = screen.getByLabelText('Options for Reading');
  expect(summary).toHaveFocus();
  const sortKey = label === 'Move up' ? 'a0' : 'a4';
  const lists = org.lists.filter((list) => list.id !== reading.id);
  const moved = { ...reading, sortKey, version: 5 };
  lists.splice(index, 0, moved);
  reload({ ...org, lists });
  pending.resolve(Response.json(moved));
  await screen.findByText('Changes saved');
  expect(summary).toHaveFocus();
  expect(calls()).toEqual([
    ['/api/v1/lists/' + reading.id, 'PATCH', { version: 4, sortKey }],
    ...reads,
  ]);
});

it.each([
  [409, 'id_conflict'],
  [400, 'invalid_name'],
  [408, 'timeout'],
] as const)('uses the appropriate create ID after %i %s', async (status, error) => {
  await mount();
  fireEvent.click(button('Create folder'));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'New folder' } });
  fetcher.mockResolvedValueOnce(Response.json({ error }, { status }));
  fireEvent.click(button('Save changes'));
  await screen.findByRole('alert');
  const first = JSON.parse(fetcher.mock.calls[0]![1]!.body as string) as { id: string };
  fetcher.mockResolvedValueOnce(Response.json(row('New folder', 8)));
  reload();
  fireEvent.click(button('Save changes'));
  await screen.findByText('Changes saved');
  const second = JSON.parse(fetcher.mock.calls[1]![1]!.body as string) as { id: string };
  expect(second.id).toMatch(/^019b76da-a800-7/);
  expect(second.id === first.id).toBe(status === 408);
  expect(calls()).toEqual([
    ['/api/v1/folders', 'POST', { id: first.id, name: 'New folder' }],
    ['/api/v1/folders', 'POST', { id: second.id, name: 'New folder' }],
    ...reads,
  ]);
});

it.each([
  [404, 'not_found'],
  [409, 'version_conflict'],
] as const)('waits for the %i reload before restoring dialog focus', async (status, error) => {
  await mount();
  action('Reading', 'Edit');
  const pending = Promise.withResolvers<Response>();
  fetcher
    .mockResolvedValueOnce(Response.json({ error }, { status }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ folders: org.folders }))
    .mockResolvedValueOnce(Response.json({ tags: org.tags }));
  fireEvent.click(button('Save changes'));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(button('Save changes')).toBeDisabled();
  pending.resolve(Response.json({ lists: org.lists.filter((list) => list.name !== 'Reading') }));
  await waitFor(() => expect(button('Create list')).toHaveFocus());
  expect(screen.queryByLabelText('Options for Reading')).toBeNull();
  expect(calls()).toEqual([
    [
      '/api/v1/lists/' + id(2),
      'PATCH',
      { name: 'Reading', color: null, folderId: null, version: 4 },
    ],
    ...reads,
  ]);
});

it('pins Inbox during optimistic reorder and sorts tied keys by ID', async () => {
  const observe = vi.fn<(next: Organization) => void>();
  const lists = org.lists.map((list) => ({ ...list, sortKey: 'a0' }));
  lists[1] = { ...lists[1]!, id: id(9) };
  await mount({ ...org, lists }, observe);
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(pending.promise);
  action('Reading', 'Move up');
  expect(observe.mock.calls[0]![0].lists.map((list) => list.name)).toEqual([
    'Inbox',
    'Reading',
    'Travel',
    'Ideas',
  ]);
  const reordered = observe.mock.calls[0]![0];
  reload(reordered);
  pending.resolve(Response.json({ ...lists[2], sortKey: 'Zz', version: 5 }));
  await screen.findByText('Changes saved');
  expect(calls()).toEqual([
    ['/api/v1/lists/' + id(2), 'PATCH', { version: 4, sortKey: 'Zz' }],
    ...reads,
  ]);
});

it('clears the previous reload failure while retrying', async () => {
  await mount();
  fetcher.mockResolvedValueOnce(Response.json({ ...org.lists[2], version: 5, sortKey: 'a0' }));
  action('Reading', 'Move up');
  fetcher.mockRejectedValueOnce(new Error('Unavailable'));
  fetcher.mockResolvedValueOnce(Response.json({ folders: org.folders }));
  fetcher.mockResolvedValueOnce(Response.json({ tags: org.tags }));
  await screen.findByText('The request failed. Please try again.');
  const pending = Promise.withResolvers<Response>();
  fetcher
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({ folders: org.folders }))
    .mockResolvedValueOnce(Response.json({ tags: org.tags }));
  fireEvent.click(button('Try again'));
  expect(screen.getByRole('status')).toBeEmptyDOMElement();
  pending.reject(new Error('Unavailable'));
  await screen.findByText('The request failed. Please try again.');
  expect(calls()).toEqual([
    ['/api/v1/lists/' + id(2), 'PATCH', { version: 4, sortKey: 'a0' }],
    ...reads,
    ...reads,
  ]);
});

it.each(['Reading', 'Projects'])(
  'opens %s options by pointer and keyboard and navigates its actions',
  async (name) => {
    await mount();
    const row = button(name);
    const summary = screen.getByLabelText('Options for ' + name);
    const details = summary.closest('details')!;
    const item = (name: string) => within(details).getByRole('button', { name });
    for (const invoke of [
      () => fireEvent.contextMenu(row),
      () => fireEvent.keyDown(row, { key: 'F10', shiftKey: true }),
      () => fireEvent.keyDown(row, { key: 'ContextMenu' }),
    ]) {
      row.focus();
      invoke();
      expect(details.open).toBe(true);
      expect(item('Edit')).toHaveFocus();
      fireEvent.keyDown(item('Edit'), { key: 'ArrowDown' });
      expect(item('Delete')).toHaveFocus();
      fireEvent.keyDown(item('Delete'), { key: 'End' });
      expect(item('Move down')).toHaveFocus();
      fireEvent.keyDown(item('Move down'), { key: 'Home' });
      expect(item('Edit')).toHaveFocus();
      fireEvent.keyDown(item('Edit'), { key: 'ArrowUp' });
      expect(item('Move down')).toHaveFocus();
      fireEvent.keyDown(item('Move down'), { key: 'Escape' });
      expect(details.open).toBe(false);
      expect(summary).toHaveFocus();
    }
  },
);
it('creates a list in the folder whose context menu opened the dialog', async () => {
  await mount();
  fireEvent.contextMenu(button('Archive'));
  fireEvent.click(
    within(screen.getByLabelText('Options for Archive').closest('details')!).getByRole('button', {
      name: 'New list in folder',
    }),
  );
  const dialog = within(screen.getByRole('dialog', { name: 'Create list' }));
  expect(dialog.getByLabelText('Folder', { exact: true })).toHaveValue(id(5));
  fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'Notes' } });
  fetcher.mockResolvedValueOnce(Response.json({ ...org.lists[1], name: 'Notes', folderId: id(5) }));
  reload();
  fireEvent.click(dialog.getByRole('button', { name: 'Save changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(calls()[0]).toEqual([
    '/api/v1/lists',
    'POST',
    {
      id: expect.stringMatching(/^019b76da-a800-7/) as unknown,
      name: 'Notes',
      folderId: id(5),
      color: null,
    },
  ]);
});
