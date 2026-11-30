import { useCallback, useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import type { PlatformApi } from '../../../services/platformApi.js';
import { known, unknown, type Remote } from '../../../lib/remote.js';
import { CopyField, Modal, refusalMessage, selectClass } from '../../../components/platform/kit.js';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog.js';
import { LinesSkeleton } from '@/components/ui/skeleton.js';
import { Button } from '@/components/ui/button.js';
import { Input } from '@/components/ui/input.js';
import { Label } from '@/components/ui/label.js';
import { Alert, AlertDescription } from '@/components/ui/alert.js';

/**
 * One platform user: their profile, what their role lets them do, their recent sign-ins, and the
 * actions a Super Admin has on them (edit, change role, switch off, reset password, end sessions).
 *
 * Every button here is drawn from what the person can do and answered by the server; the server holds
 * the keys, the subset rule, the "never yourself" rule and the last-Super-Admin rule, and its refusal
 * is shown in words. A password is shown once, masked, and is not kept.
 */

export const ROLE_OPTIONS: readonly { key: string; label: string }[] = [
  { key: 'super_admin', label: 'Super Admin' },
  { key: 'sales', label: 'Salesperson' },
  { key: 'support', label: 'Support' },
  { key: 'billing', label: 'Billing' },
  { key: 'read_only', label: 'Read Only' },
];

export interface DirectoryRow {
  readonly platformUserId: string;
  readonly email: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly roleKey: string;
  readonly roleName: string;
  readonly status: string;
  readonly createdAt: string;
  readonly lastLoginAt: string | null;
  readonly employeeCode: string | null;
  readonly joinedOn: string | null;
  readonly sessionsRevokedAt: string | null;
}

interface Detail extends DirectoryRow {
  readonly responsibilities: readonly { key: string; name: string; description: string }[];
}
interface Attempt {
  readonly occurredAt: string; readonly method: string; readonly outcome: string;
  readonly reason: string | null; readonly ip: string | null; readonly userAgent: string | null;
}

type Pending = 'role' | 'status' | 'password' | 'sessions' | null;

const when = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
};

export function PlatformUserDialog(props: {
  api: PlatformApi;
  user: DirectoryRow;
  /** The signed-in person: the server refuses every action on yourself, so the buttons are not drawn. */
  selfId: string;
  onClose: () => void;
  /** Called after any change so the list behind reads again. */
  onChanged: () => void;
}): ReactElement {
  const { api, user } = props;
  const isSelf = user.platformUserId === props.selfId;
  const base = `/users/${user.platformUserId}`;

  const [detail, setDetail] = useState<Remote<Detail>>(unknown<Detail>());
  const [attempts, setAttempts] = useState<Remote<readonly Attempt[]>>(unknown<readonly Attempt[]>());
  const [fullName, setFullName] = useState(user.fullName);
  const [email, setEmail] = useState(user.email);
  const [phone, setPhone] = useState(user.phone ?? '');
  const [employeeCode, setEmployeeCode] = useState(user.employeeCode ?? '');
  const [joinedOn, setJoinedOn] = useState(user.joinedOn ?? '');
  const [role, setRole] = useState(user.roleKey);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [password, setPassword] = useState<string | null>(null);

  const readDetail = useCallback(async (): Promise<void> => {
    try { setDetail(known(await api.get<Detail>(base))); } catch { setDetail(unknown<Detail>('read-failed')); }
  }, [api, base]);
  const readAttempts = useCallback(async (): Promise<void> => {
    try { setAttempts(known(await api.get<readonly Attempt[]>(`${base}/activity`))); } catch { setAttempts(unknown<readonly Attempt[]>('read-failed')); }
  }, [api, base]);
  useEffect(() => { void readDetail(); void readAttempts(); }, [readDetail, readAttempts]);

  async function run(work: () => Promise<string>): Promise<void> {
    setBusy(true); setRefusal(null); setNotice(null);
    try {
      setNotice(await work());
      props.onChanged();
      await Promise.all([readDetail(), readAttempts()]);
    } catch (error) {
      setRefusal(refusalMessage(error, 'nothing was changed'));
    } finally {
      setBusy(false); setPending(null);
    }
  }

  const profileChanged = fullName.trim() !== user.fullName || email.trim() !== user.email || phone.trim() !== (user.phone ?? '')
    || employeeCode.trim() !== (user.employeeCode ?? '') || joinedOn !== (user.joinedOn ?? '');

  const saveProfile = (): Promise<void> => run(async () => {
    await api.patch(base, {
      fullName: fullName.trim(), email: email.trim(), phone: phone.trim(), employeeCode: employeeCode.trim(), joinedOn,
    });
    return 'Saved.';
  });

  const roleLabel = ROLE_OPTIONS.find((o) => o.key === role)?.label ?? role;
  const active = user.status === 'active';

  return (
    <>
      <Modal open wide title={user.fullName} description={`${user.email} · ${user.roleName}`} onClose={props.onClose} busy={busy}>
        <div className="flex flex-col gap-5">
          {refusal !== null && <Alert variant="destructive"><AlertDescription>{refusal}</AlertDescription></Alert>}
          {notice !== null && <div role="status" className="rounded-md border border-border bg-secondary p-2.5 text-sm">{notice}</div>}
          {password !== null && (
            <div className="flex flex-col gap-2 rounded-lg border border-primary/40 bg-primary/10 p-4">
              <span className="text-sm font-bold text-primary">New password</span>
              <span className="text-sm leading-relaxed">Hand it to them directly. It is shown once and cannot be read again; they are signed out everywhere.</span>
              <CopyField label="Password" value={password} secret />
            </div>
          )}

          <section className="flex flex-col gap-3">
            <h3 className="m-0 text-xs font-bold uppercase tracking-wide text-muted-foreground">Profile</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1"><Label htmlFor="pu-name" className="text-xs">Full name</Label>
                <Input id="pu-name" value={fullName} onChange={(e) => setFullName(e.target.value)} /></div>
              <div className="flex flex-col gap-1"><Label htmlFor="pu-email" className="text-xs">Email</Label>
                <Input id="pu-email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
              <div className="flex flex-col gap-1"><Label htmlFor="pu-phone" className="text-xs">Mobile number</Label>
                <Input id="pu-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" /></div>
              <div className="flex flex-col gap-1"><Label htmlFor="pu-code" className="text-xs">Employee ID</Label>
                <Input id="pu-code" value={employeeCode} onChange={(e) => setEmployeeCode(e.target.value)} placeholder="optional" /></div>
              <div className="flex flex-col gap-1"><Label htmlFor="pu-joined" className="text-xs">Joining date</Label>
                <Input id="pu-joined" type="date" value={joinedOn} onChange={(e) => setJoinedOn(e.target.value)} /></div>
              <div className="flex flex-col gap-1"><span className="text-xs font-medium">Account</span>
                <span className="text-sm">{active ? 'Active' : user.status}{user.sessionsRevokedAt !== null ? ` · sessions ended ${when(user.sessionsRevokedAt)}` : ''}</span>
                <span className="text-xs text-muted-foreground">Created {when(user.createdAt)}</span></div>
            </div>
            <div><Button type="button" size="sm" disabled={busy || !profileChanged} onClick={() => { void saveProfile(); }}>Save profile</Button></div>
          </section>

          <section className="flex flex-col gap-3">
            <h3 className="m-0 text-xs font-bold uppercase tracking-wide text-muted-foreground">Role</h3>
            {isSelf ? (
              <span className="text-sm text-muted-foreground">This is your own account: you cannot change your role, switch yourself off or end your own sessions here.</span>
            ) : (
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex min-w-[200px] flex-col gap-1"><Label htmlFor="pu-role" className="text-xs">Platform role</Label>
                  <select id="pu-role" className={selectClass} value={role} onChange={(e) => setRole(e.target.value)}>
                    {ROLE_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </select></div>
                <Button type="button" size="sm" variant="outline" disabled={busy || role === user.roleKey} onClick={() => setPending('role')}>Change role</Button>
              </div>
            )}
            <div className="text-xs text-muted-foreground">Permissions come from the role; platform roles are fixed and are not edited per person.</div>
            {detail.state === 'unknown'
              ? (detail.reason === 'never-read' ? <LinesSkeleton label="responsibilities" lines={3} /> : <span className="text-sm text-muted-foreground">Responsibilities could not be read.</span>)
              : (
                <ul className="m-0 grid list-none gap-x-4 gap-y-1 p-0 sm:grid-cols-2" aria-label="What this role can do">
                  {detail.value.responsibilities.map((r) => (
                    <li key={r.key} className="text-sm" title={r.description}>{r.name}</li>
                  ))}
                </ul>
              )}
          </section>

          {!isSelf && (
            <section className="flex flex-col gap-3">
              <h3 className="m-0 text-xs font-bold uppercase tracking-wide text-muted-foreground">Account actions</h3>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPending('status')}>{active ? 'Deactivate account' : 'Activate account'}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPending('password')}>Reset password</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setPending('sessions')}>End all sessions</Button>
              </div>
            </section>
          )}

          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-xs font-bold uppercase tracking-wide text-muted-foreground">Sign-in activity</h3>
            {attempts.state === 'unknown'
              ? (attempts.reason === 'never-read' ? <LinesSkeleton label="sign-in activity" lines={3} /> : <span className="text-sm text-muted-foreground">Sign-in activity could not be read, so it is unknown — not empty.</span>)
              : attempts.value.length === 0
                ? <span className="text-sm text-muted-foreground">No sign-in attempts in the last 30 days.</span>
                : (
                  <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
                    {attempts.value.map((a, i) => (
                      <li key={`${a.occurredAt}-${i}`} className="flex flex-wrap gap-x-3 py-1.5 text-xs">
                        <time dateTime={a.occurredAt} className="font-mono tabular-nums">{when(a.occurredAt)}</time>
                        <span className={a.outcome === 'success' ? '' : 'font-semibold text-destructive'}>{a.outcome === 'success' ? 'Signed in' : `Refused: ${a.reason ?? 'unknown'}`}</span>
                        <span className="text-muted-foreground">{a.method}</span>
                        <span className="font-mono text-muted-foreground">{a.ip ?? ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
          </section>
        </div>
      </Modal>

      <ConfirmDialog open={pending === 'role'} title="Change role" confirmLabel="Change role" busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => { void run(async () => { await api.post(`${base}/role`, { roleKey: role }); return `Role changed to ${roleLabel}. They were signed out everywhere and sign in again with the new role.`; }); }}>
        Make {user.fullName} {roleLabel}. Their current sessions end now, because a session carries its role.
      </ConfirmDialog>
      <ConfirmDialog open={pending === 'status'} title={active ? 'Deactivate account' : 'Activate account'} destructive={active}
        confirmLabel={active ? 'Deactivate' : 'Activate'} busy={busy} onCancel={() => setPending(null)}
        onConfirm={() => { void run(async () => { await api.post(`${base}/status`, { status: active ? 'disabled' : 'active' }); return active ? 'Account deactivated.' : 'Account activated.'; }); }}>
        {active ? `${user.fullName} will be unable to sign in or act, from their next request. You can activate them again.` : `${user.fullName} will be able to sign in again.`}
      </ConfirmDialog>
      <ConfirmDialog open={pending === 'password'} title="Reset password" destructive confirmLabel="Reset password" busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => { void run(async () => { const result = await api.post<{ password: string }>(`${base}/password`, {}); setPassword(result.password); return 'Password reset.'; }); }}>
        A new password is made and shown once. Their old password stops working at once.
      </ConfirmDialog>
      <ConfirmDialog open={pending === 'sessions'} title="End all sessions" destructive confirmLabel="End sessions" busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => { void run(async () => { await api.post(`${base}/sessions/revoke`, {}); return 'All sessions ended. They sign in again to continue.'; }); }}>
        Every browser {user.fullName} is signed in on is signed out at its next request.
      </ConfirmDialog>
    </>
  );
}
