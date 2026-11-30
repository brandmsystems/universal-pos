import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Staff } from '../src/features/users/platform/Staff.js';
import { PlatformApiError, type PlatformApi } from '../src/services/platformApi.js';

/**
 * The Platform users screen and its dialog: what they send, and what they say.
 * The rules behind the buttons (subset rule, never yourself, last Super Admin, key checks) are the
 * server's, held by `backend/tests/http/platformUsers.test.ts`; here the screen is held to the contract.
 */

let root: Root | null = null;
let host: HTMLElement;
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); });

const ME = 'u-admin';
const person = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  platformUserId: id, email: `${id}@platform.test`, fullName: `Person ${id}`, phone: null, roleKey: 'support', roleName: 'Support',
  status: 'active', createdAt: '2026-01-01T00:00:00.000Z', lastLoginAt: null, employeeCode: null, joinedOn: null, sessionsRevokedAt: null, ...over,
});

interface Call { method: string; path: string; body?: unknown }
function fakeApi(opts: { users?: Record<string, unknown>[]; failPost?: (path: string) => PlatformApiError | null; created?: Record<string, unknown> } = {}): { api: PlatformApi; calls: Call[] } {
  const calls: Call[] = [];
  const users = opts.users ?? [person('u1'), person(ME, { fullName: 'Me Admin', roleKey: 'super_admin', roleName: 'Super Admin' })];
  const api = {
    get: async (path: string) => {
      calls.push({ method: 'GET', path });
      if (path === '/users') return users;
      if (/^\/users\/[^/]+\/activity$/.test(path)) return [
        { occurredAt: '2026-11-30T10:00:00.000Z', method: 'password', outcome: 'success', reason: null, ip: '10.0.0.9', userAgent: null },
        { occurredAt: '2026-11-30T09:00:00.000Z', method: 'password', outcome: 'rejected', reason: 'credential_invalid', ip: '10.0.0.9', userAgent: null },
      ];
      const id = path.split('/')[2]!;
      return { ...users.find((u) => u['platformUserId'] === id)!, responsibilities: [{ key: 'platform.audit.view', name: 'View the platform audit log', description: 'x' }] };
    },
    post: async (path: string, body: unknown) => {
      calls.push({ method: 'POST', path, body });
      const failure = opts.failPost?.(path) ?? null;
      if (failure !== null) throw failure;
      if (path === '/users') return opts.created ?? {};
      if (path.endsWith('/password')) return { password: 'Generated-Pass-123' };
      return {};
    },
    patch: async (path: string, body: unknown) => { calls.push({ method: 'PATCH', path, body }); return {}; },
  } as unknown as PlatformApi;
  return { api, calls };
}

const tick = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function show(api: PlatformApi): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(<Staff api={api} selfId={ME} />); });
  await tick();
}
const buttons = (text: string): HTMLButtonElement[] => [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text) as HTMLButtonElement[];
const click = async (el: Element | undefined): Promise<void> => { expect(el, 'the control exists').toBeDefined(); await act(async () => { (el as HTMLElement).click(); }); await tick(); };
async function type(el: Element, value: string): Promise<void> {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const input = (selector: string): HTMLInputElement => document.querySelector(selector) as HTMLInputElement;

describe('creating a platform user', () => {
  async function fill(extra = true): Promise<void> {
    await click(buttons('New platform user')[0]);
    const inputs = [...host.querySelectorAll('input')];
    await type(inputs[0]!, 'new@platform.test');
    await type(inputs[1]!, 'New Person');
    const select = host.querySelector('select:not([aria-label])') as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'billing');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (extra) {
      await type(input('[aria-label="Mobile number"]'), '+91 98765 43210');
      await type(input('[aria-label="Employee ID"]'), 'EMP-7');
      await type(input('[aria-label="Joining date"]'), '2025-04-01');
    }
  }

  it('with no password sends none, and shows the one the server made, once', async () => {
    const { api, calls } = fakeApi({ created: { platformUserId: 'n1', email: 'new@platform.test', roleKey: 'billing', generatedPassword: 'Server-Made-Pass-9' } });
    await show(api);
    await fill();
    await click(buttons('Create platform user')[0]);
    const post = calls.find((c) => c.method === 'POST' && c.path === '/users')!;
    expect(post.body).toEqual({ email: 'new@platform.test', fullName: 'New Person', roleKey: 'billing', phone: '+91 98765 43210', employeeCode: 'EMP-7', joinedOn: '2025-04-01' });
    expect(Object.keys(post.body as object)).not.toContain('password');
    expect(host.textContent).toContain('new@platform.test was created.');
    expect(host.textContent).toContain('The server made it, so nobody had to invent one.');
  });

  it('sends a typed password only when one was typed, and omits empty optional fields', async () => {
    const { api, calls } = fakeApi();
    await show(api);
    await fill(false);
    await type(host.querySelector('input[type="password"]')!, 'a-typed-password-12');
    await click(buttons('Create platform user')[0]);
    expect(calls.find((c) => c.path === '/users' && c.method === 'POST')!.body)
      .toEqual({ email: 'new@platform.test', fullName: 'New Person', roleKey: 'billing', password: 'a-typed-password-12' });
  });

  it('will not submit a password shorter than 12 characters', async () => {
    const { api } = fakeApi();
    await show(api);
    await fill(false);
    await type(host.querySelector('input[type="password"]')!, 'short');
    expect(buttons('Create platform user')[0]!.disabled).toBe(true);
  });
});

describe('managing a person', () => {
  const open = async (api: PlatformApi): Promise<void> => {
    await show(api);
    await click(buttons('Manage')[0]);
  };

  it('opens a dialog that reads the detail and the sign-in activity, and shows both', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    expect(calls.map((c) => c.path)).toEqual(expect.arrayContaining(['/users/u1', '/users/u1/activity']));
    const text = document.body.textContent ?? '';
    expect(text).toContain('View the platform audit log');
    expect(text).toContain('Signed in');
    expect(text).toContain('Refused: credential_invalid');
    expect(text).toContain('Permissions come from the role');
  });

  it('saves the profile with only a PATCH, sending the fields shown', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    expect(buttons('Save profile')[0]!.disabled, 'nothing changed yet').toBe(true);
    await type(input('#pu-code'), 'E-100');
    await type(input('#pu-joined'), '2025-06-01');
    await click(buttons('Save profile')[0]);
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.path).toBe('/users/u1');
    expect(patch.body).toMatchObject({ employeeCode: 'E-100', joinedOn: '2025-06-01', fullName: 'Person u1' });
  });

  it('changing the role asks first, then posts the chosen role', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    const select = input('#pu-role') as unknown as HTMLSelectElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'billing');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click(buttons('Change role')[0]);
    expect(calls.some((c) => c.path.endsWith('/role')), 'nothing sent before the confirmation').toBe(false);
    expect(document.body.textContent).toContain('Their current sessions end now');
    await click(buttons('Change role').at(-1));
    expect(calls.find((c) => c.path === '/users/u1/role')).toMatchObject({ method: 'POST', body: { roleKey: 'billing' } });
  });

  it('deactivates only after confirmation, sending status disabled', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    await click(buttons('Deactivate account')[0]);
    expect(calls.some((c) => c.path.endsWith('/status'))).toBe(false);
    await click(buttons('Deactivate').at(-1));
    expect(calls.find((c) => c.path === '/users/u1/status')).toMatchObject({ body: { status: 'disabled' } });
  });

  it('reset password shows the new password once, masked, after confirmation', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    await click(buttons('Reset password')[0]);
    expect(calls.some((c) => c.path.endsWith('/password'))).toBe(false);
    await click(buttons('Reset password').at(-1));
    expect(calls.some((c) => c.path === '/users/u1/password')).toBe(true);
    expect(document.body.textContent).toContain('It is shown once and cannot be read again');
    expect(document.body.textContent, 'masked until revealed').not.toContain('Generated-Pass-123');
  });

  it('ending sessions posts to the revoke route after confirmation', async () => {
    const { api, calls } = fakeApi();
    await open(api);
    await click(buttons('End all sessions')[0]);
    await click(buttons('End sessions').at(-1));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/users/u1/sessions/revoke')).toBe(true);
    expect(document.body.textContent).toContain('All sessions ended.');
  });

  it('shows the server\'s sentence for a refusal and says so for a 403', async () => {
    const refused = fakeApi({ failPost: () => new PlatformApiError({ kind: 'refused', status: 409 } as never, 'this is the last active Super Admin; make another one before changing this role.') });
    await open(refused.api);
    await click(buttons('Deactivate account')[0]);
    await click(buttons('Deactivate').at(-1));
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('This is the last active Super Admin');
    act(() => root?.unmount()); host.remove(); document.body.innerHTML = '';

    const forbidden = fakeApi({ failPost: () => new PlatformApiError({ kind: 'refused', status: 403 } as never, 'forbidden') });
    await open(forbidden.api);
    await click(buttons('End all sessions')[0]);
    await click(buttons('End sessions').at(-1));
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('Your role is not allowed to do this.');
  });

  it('on your own account the role, deactivate, reset and revoke controls are not drawn', async () => {
    const { api } = fakeApi({ users: [person(ME, { fullName: 'Me Admin', roleKey: 'super_admin', roleName: 'Super Admin' })] });
    await open(api);
    expect(document.body.textContent).toContain('This is your own account');
    for (const label of ['Change role', 'Deactivate account', 'Reset password', 'End all sessions']) {
      expect(buttons(label), label).toHaveLength(0);
    }
    expect(buttons('Save profile')[0], 'but you can still edit your profile').toBeDefined();
  });
});
