import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../src/api-client';
import { ActingAsBar } from '../src/components/acting-as-bar';
import { createActingAsStore } from '../src/hooks/use-acting-as';
import { json, mockServer } from './fixtures';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe('createActingAsStore', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts from the default and persists each change', () => {
    const storage = memoryStorage();
    const store = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storageKey: 'test.acting-as',
      storage,
    });
    expect(store.get()).toEqual({ identity: 'reviewer-a', role: 'reviewer' });

    store.set({ identity: 'reviewer-b', role: 'lead' });
    expect(store.get()).toEqual({ identity: 'reviewer-b', role: 'lead' });
    expect(JSON.parse(storage.data.get('test.acting-as') ?? '')).toEqual({
      identity: 'reviewer-b',
      role: 'lead',
    });
  });

  it('restores a stored choice and ignores unusable stored values', () => {
    const stored = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storage: memoryStorage({ 'marrow.acting-as': '{"identity":"reviewer-b","role":"lead"}' }),
    });
    expect(stored.get()).toEqual({ identity: 'reviewer-b', role: 'lead' });

    const broken = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storage: memoryStorage({ 'marrow.acting-as': '{"identity":42' }),
    });
    expect(broken.get()).toEqual({ identity: 'reviewer-a', role: 'reviewer' });
  });

  it('uses localStorage by default', () => {
    // Stubbed, because Node's own localStorage global hides jsdom's in this test run.
    vi.stubGlobal('localStorage', memoryStorage());
    const first = createActingAsStore({ defaultActingAs: { identity: 'a', role: 'reviewer' } });
    first.set({ identity: 'reviewer-c', role: 'reviewer' });
    const second = createActingAsStore({ defaultActingAs: { identity: 'a', role: 'reviewer' } });
    expect(second.get().identity).toBe('reviewer-c');
  });
});

describe('ActingAsBar', () => {
  it('shows the current identity, the allowed roles and the demo-only note', () => {
    const store = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storage: null,
    });
    render(<ActingAsBar store={store} allowedRoles={['reviewer', 'lead']} />);

    const group = screen.getByRole('group', { name: 'Acting as' });
    expect(group).toHaveProperty(
      'textContent',
      expect.stringContaining('Requests are sent as reviewer-a, role reviewer.'),
    );
    expect(
      screen.getByText(
        'This switcher is for demo purposes only. It is not an authentication control.',
      ),
    ).toBeDefined();
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['reviewer', 'lead']);
  });

  it('changes the identity sent with the next request, without a reload', async () => {
    const user = userEvent.setup();
    const store = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storage: null,
    });
    const server = mockServer({ 'GET /jobs': () => json(200, { jobs: [] }) });
    const client = createApiClient({
      baseUrl: server.baseUrl,
      fetch: server.fetch,
      getActingAs: store.get,
    });
    render(<ActingAsBar store={store} allowedRoles={['reviewer', 'lead']} />);

    const identity = screen.getByRole('textbox', { name: 'Identity' });
    await user.clear(identity);
    await user.type(identity, 'reviewer-b');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'lead');
    await client.listJobs();

    expect(server.calls[0]?.headers.get('X-Acting-Identity')).toBe('reviewer-b');
    expect(server.calls[0]?.headers.get('X-Acting-Role')).toBe('lead');
    expect(screen.getByText('Requests are sent as reviewer-b, role lead.')).toBeDefined();
  });

  it('can be used with the keyboard alone', async () => {
    const user = userEvent.setup();
    const store = createActingAsStore({
      defaultActingAs: { identity: 'reviewer-a', role: 'reviewer' },
      storage: null,
    });
    render(<ActingAsBar store={store} allowedRoles={['reviewer', 'lead']} />);

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Identity' }));
    await user.keyboard('{End}-2');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Role' }));
    expect(store.get().identity).toBe('reviewer-a-2');
  });

  it('shows a stored role that is not allowed, instead of hiding it', () => {
    const store = createActingAsStore({
      defaultActingAs: { identity: 'demo-agent', role: 'agent' },
      storage: null,
    });
    render(<ActingAsBar store={store} allowedRoles={['reviewer']} />);
    const select = screen.getByRole('combobox', { name: 'Role' }) as HTMLSelectElement;
    expect(select.value).toBe('agent');
    expect(screen.getByRole('option', { name: 'agent (cannot record verdicts)' })).toBeDefined();
  });
});
