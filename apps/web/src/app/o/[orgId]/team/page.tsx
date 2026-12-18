'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { PageHeader } from '@/components/AppShell';
import { Alert, Badge, Button, Card, Input, PageLoading, Select } from '@/components/ui';
import { api, ApiError, Invitation, Member } from '@/lib/api';
import { MessageKey, useI18n } from '@/lib/i18n';
import { useOrg } from '@/lib/org';

export default function TeamPage() {
  const { org, me, can, roleKeys } = useOrg();
  const { t, tx, formatDate } = useI18n();
  const manage = can('members:manage');
  const isOwner = org.myRole === 'owner';
  const base = `/organizations/${org.id}`;

  const [members, setMembers] = useState<Member[] | null>(null);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [role, setRole] = useState('farmer');
  const [inviting, setInviting] = useState(false);

  const roleLabel = (r: string) => t(`role.${r}` as MessageKey);
  const assignable = roleKeys.filter((r) => r !== 'owner' || isOwner);
  const explain = useCallback(
    (e: unknown) => setError(e instanceof ApiError ? tx(`team.${e.code}`, 'common.error') : t('common.error')),
    [t, tx],
  );

  const load = useCallback(async () => {
    try {
      const [m, i] = await Promise.all([
        api<Member[]>(`${base}/members`),
        manage ? api<Invitation[]>(`${base}/invitations`) : Promise.resolve([]),
      ]);
      setMembers(m);
      setInvitations(i);
    } catch (e) {
      explain(e);
    }
  }, [base, manage, explain]);

  useEffect(() => {
    load();
  }, [load]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await load();
    } catch (e) {
      explain(e);
    } finally {
      setBusyId(null);
    }
  }

  async function invite(e: FormEvent) {
    e.preventDefault();
    setInviting(true);
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/invitations`, { method: 'POST', body: { email: email.trim(), role } });
      setEmail('');
      setNotice(t('team.inviteSent'));
      await load();
    } catch (err) {
      explain(err);
    } finally {
      setInviting(false);
    }
  }

  if (!members) return error ? <Alert>{error}</Alert> : <PageLoading />;

  return (
    <>
      <PageHeader title={t('team.title')} />
      <div className="space-y-6">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        {manage && (
          <Card title={t('team.invite')}>
            <form onSubmit={invite} className="grid gap-4 sm:grid-cols-[1fr_14rem_auto] sm:items-end">
              <Input label={t('common.email')} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              <Select label={t('team.role')} value={role} onChange={(e) => setRole(e.target.value)}>
                {assignable.map((r) => (
                  <option key={r} value={r}>
                    {roleLabel(r)}
                  </option>
                ))}
              </Select>
              <Button type="submit" loading={inviting} disabled={!email}>
                {t('team.inviteSend')}
              </Button>
            </form>
          </Card>
        )}

        <Card title={`${t('team.members')} (${members.length})`}>
          <ul className="-my-3 divide-y divide-stone-100">
            {members.map((m) => {
              const self = m.userId === me.id;
              const editable = manage && (m.role !== 'owner' || isOwner);
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                    <p className="truncate text-sm font-medium text-stone-900">
                      {m.fullName || m.email} {self && <span className="font-normal text-stone-500">({t('team.you')})</span>}
                    </p>
                    <p className="truncate text-xs text-stone-500">{m.email}</p>
                  </div>
                  {m.status === 'suspended' && <Badge tone="amber">{t('team.status.suspended')}</Badge>}
                  {editable ? (
                    <div className="w-56">
                      <Select
                        aria-label={t('team.role')}
                        value={m.role}
                        disabled={busyId === m.id}
                        onChange={(e) => act(m.id, () => api(`${base}/members/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }))}
                      >
                        {assignable.map((r) => (
                          <option key={r} value={r}>
                            {roleLabel(r)}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : (
                    <Badge tone={m.role === 'owner' ? 'green' : 'neutral'}>{roleLabel(m.role)}</Badge>
                  )}
                  {editable && !self && (
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        disabled={busyId === m.id}
                        onClick={() =>
                          act(m.id, () =>
                            api(`${base}/members/${m.id}`, {
                              method: 'PATCH',
                              body: { status: m.status === 'active' ? 'suspended' : 'active' },
                            }),
                          )
                        }
                      >
                        {m.status === 'active' ? t('team.suspend') : t('team.reactivate')}
                      </Button>
                      <Button
                        variant="danger"
                        disabled={busyId === m.id}
                        onClick={() => {
                          if (window.confirm(t('team.removeConfirm', { email: m.email })))
                            act(m.id, () => api(`${base}/members/${m.id}`, { method: 'DELETE' }));
                        }}
                      >
                        {t('team.remove')}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        {manage && (
          <Card title={t('team.invitations')}>
            {invitations.length === 0 ? (
              <p className="text-sm text-stone-500">{t('team.noInvitations')}</p>
            ) : (
              <ul className="-my-3 divide-y divide-stone-100">
                {invitations.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                    <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                      <p className="truncate text-sm font-medium text-stone-900">{i.email}</p>
                      <p className="text-xs text-stone-500">
                        {i.expired ? t('team.expired') : `${t('team.expires')} ${formatDate(i.expiresAt)}`}
                      </p>
                    </div>
                    <Badge>{roleLabel(i.role)}</Badge>
                    <Button
                      variant="ghost"
                      disabled={busyId === i.id}
                      onClick={() => act(i.id, () => api(`${base}/invitations/${i.id}`, { method: 'DELETE' }))}
                    >
                      {t('team.cancelInvite')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
