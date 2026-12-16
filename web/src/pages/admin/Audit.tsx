import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, DataTable, Field, Loading, Modal, PageHead, Tabs } from '../../components/ui';
import { dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { actionLabel } from './Dashboard';

type Tab = 'audit' | 'logins' | 'emails';

export function AuditPage() {
  const [tab, setTab] = useState<Tab>('audit');
  return (
    <>
      <PageHead eyebrow="07 · Audit" title="Auditní protokol">
        <p className="muted" style={{ marginBottom: 0 }}>Záznamy jsou pouze pro čtení – aplikace neumožňuje jejich úpravu ani smazání.</p>
      </PageHead>
      <Tabs<Tab> value={tab} onChange={setTab} items={[{ id: 'audit', label: 'Operace' }, { id: 'logins', label: 'Přihlášení' }, { id: 'emails', label: 'Odeslané e-maily' }]} />
      {tab === 'audit' && <AuditLog />}
      {tab === 'logins' && <Logins />}
      {tab === 'emails' && <Emails />}
    </>
  );
}

function AuditLog() {
  const [f, setF] = useState({ action: '', actor: '', tenantId: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data } = useApi<{ items: { _id: string; at: string; action: string; actor: { kind: string; email?: string }; tenantId?: string; target?: string; ip?: string; detail?: unknown }[] }>(`/admin/audit${qs ? `?${qs}` : ''}`);
  return (
    <>
      <div className="form-row">
        <Field label="Akce začíná"><input type="text" placeholder="tenant., subscription., admin." value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} /></Field>
        <Field label="Provedl (e-mail)"><input type="text" value={f.actor} onChange={(e) => setF({ ...f, actor: e.target.value })} /></Field>
        <Field label="ID tenanta"><input type="text" value={f.tenantId} onChange={(e) => setF({ ...f, tenantId: e.target.value.toUpperCase() })} /></Field>
      </div>
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(r) => r._id}
          columns={[
            { head: 'Čas', cell: (r) => <span className="num nowrap">{dateTime(r.at)}</span> },
            { head: 'Akce', cell: (r) => <>{actionLabel(r.action)}<div className="mono muted">{r.action}</div></> },
            { head: 'Provedl', cell: (r) => r.actor.email ?? r.actor.kind },
            { head: 'Tenant', cell: (r) => (r.tenantId ? <Link className="mono" to={`/admin/pronajmy/${r.tenantId}`}>{r.tenantId}</Link> : '—') },
            { head: 'IP', cell: (r) => <span className="mono">{r.ip ?? '—'}</span> },
          ]}
          mobile={(r) => ({ title: actionLabel(r.action), meta: [<><span>{dateTime(r.at)}</span><span>{r.actor.email ?? r.actor.kind}</span></>] })}
        />
      )}
    </>
  );
}

function Logins() {
  const [failedOnly, setFailedOnly] = useState(false);
  const { data } = useApi<{ items: { _id: string; at: string; kind: string; email: string; success: boolean; reason?: string; ip?: string; tenantId?: string }[] }>(`/admin/login-events${failedOnly ? '?failedOnly=1' : ''}`);
  return (
    <>
      <label className="check"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> Jen neúspěšné pokusy (bezpečnostní události)</label>
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(r) => r._id}
          columns={[
            { head: 'Čas', cell: (r) => <span className="num nowrap">{dateTime(r.at)}</span> },
            { head: 'Účet', cell: (r) => <>{r.email}<div className="muted small">{r.kind === 'admin' ? 'Administrátor' : `Firma ${r.tenantId ?? ''}`}</div></> },
            { head: 'Výsledek', cell: (r) => <Badge status={r.success ? 'ok' : 'failed'} label={r.success ? 'Úspěch' : `Neúspěch${r.reason ? ` · ${r.reason}` : ''}`} /> },
            { head: 'IP', cell: (r) => <span className="mono">{r.ip ?? '—'}</span> },
          ]}
          mobile={(r) => ({ title: r.email, meta: [<><span>{dateTime(r.at)}</span><Badge status={r.success ? 'ok' : 'failed'} label={r.success ? 'Úspěch' : 'Neúspěch'} /></>] })}
        />
      )}
    </>
  );
}

function Emails() {
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { data } = useApi<{ items: { _id: string; at: string; to: string; subject: string; status: string; error?: string; category: string }[] }>(`/admin/email-log${status ? `?status=${status}` : ''}`);
  const detail = useApi<{ subject: string; html?: string; to: string }>(open ? `/admin/email-log/${open}` : null);
  return (
    <>
      <Field label="Stav">
        <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 260 }}>
          <option value="">Vše</option><option value="sent">Odesláno</option><option value="logged">Zaznamenáno (vývoj)</option><option value="failed">Selhalo</option>
        </select>
      </Field>
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(r) => r._id}
          onRowClick={(r) => setOpen(r._id)}
          columns={[
            { head: 'Čas', cell: (r) => <span className="num nowrap">{dateTime(r.at)}</span> },
            { head: 'Příjemce', cell: (r) => r.to },
            { head: 'Předmět', cell: (r) => r.subject },
            { head: 'Typ', cell: (r) => r.category },
            { head: 'Stav', cell: (r) => <><Badge status={r.status} />{r.error && <div className="small" style={{ color: 'var(--error)' }}>{r.error}</div>}</> },
          ]}
          mobile={(r) => ({ title: r.subject, meta: [<><span>{r.to}</span><Badge status={r.status} /></>] })}
        />
      )}
      {open && detail.data && (
        <Modal title={detail.data.subject} onClose={() => setOpen(null)}>
          <p className="small muted">Příjemce: {detail.data.to}</p>
          {detail.data.html ? <iframe title="Obsah e-mailu" className="email-preview" sandbox="" srcDoc={detail.data.html} /> : <p className="muted">Obsah se u skutečně odeslaných e-mailů neukládá.</p>}
        </Modal>
      )}
    </>
  );
}
