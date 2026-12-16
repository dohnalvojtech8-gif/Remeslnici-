import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Alert, Badge, DataTable, Loading, PageHead, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';
import { dateTime, STATUS_LABEL } from '../../lib/format';
import { useLiveEvents } from '../../lib/live';
import { useApi } from '../../lib/useApi';
import { LiveState, PRIORITIES, Thread, TICKET_STATUS_CLASS, type Ticket, type TicketMessage } from '../company/Support';

const FILTERS = [
  { id: 'active', label: 'Otevřené' }, { id: 'new', label: 'Nové' }, { id: 'waiting_customer', label: 'Čeká na zákazníka' },
  { id: 'resolved', label: 'Vyřešené' }, { id: 'closed', label: 'Uzavřené' }, { id: '', label: 'Vše' },
];
const PRIO_CLASS: Record<string, string> = { urgent: 'failed', high: 'warn', normal: 'skipped', low: 'skipped' };

interface ListRes { items: Ticket[]; counts: Record<string, number>; unread: number; admins: { id: string; name: string }[] }

/** SUPERADMIN – live podpora: fronta požadavků všech firem. */
export function SupportDesk() {
  const [status, setStatus] = useState('active');
  const [assigned, setAssigned] = useState('');
  const [q, setQ] = useState('');
  const qs = new URLSearchParams();
  if (status) qs.set('status', status);
  if (assigned) qs.set('assigned', assigned);
  if (q.trim()) qs.set('q', q.trim());
  const { data, error, reload } = useApi<ListRes>(`/admin/support?${qs}`);
  const live = useLiveEvents('/admin/support/stream', () => void reload());
  const nav = useNavigate();
  return (
    <>
      <PageHead eyebrow="Zákazníci" title="Live podpora" actions={<LiveState on={live} />}>
        {data && <div className="head-meta"><span className="small">Nové <strong className="num">{data.counts.new ?? 0}</strong> · Řeší se <strong className="num">{data.counts.open ?? 0}</strong> · Čeká na zákazníka <strong className="num">{data.counts.waiting_customer ?? 0}</strong> · Nepřečtené <strong className="num copper-text">{data.unread}</strong></span></div>}
      </PageHead>
      <div className="filters">
        <label className="sr-only" htmlFor="sd-q">Hledat</label>
        <input id="sd-q" type="search" placeholder="Předmět, jméno nebo #číslo…" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="sr-only" htmlFor="sd-s">Stav</label>
        <select id="sd-s" value={status} onChange={(e) => setStatus(e.target.value)}>{FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}</select>
        <label className="sr-only" htmlFor="sd-a">Přiřazení</label>
        <select id="sd-a" value={assigned} onChange={(e) => setAssigned(e.target.value)}><option value="">Kdokoli</option><option value="me">Moje</option><option value="none">Nepřiřazené</option></select>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(t) => t.id}
          onRowClick={(t) => nav(`/admin/podpora/${t.id}`)}
          empty="Žádné požadavky pro zvolený filtr."
          columns={[
            { head: '#', cell: (t) => <span className="mono">#{t.number}</span> },
            { head: 'Předmět', cell: (t) => <>{t.unread && <span className="unread-dot" aria-label="Nepřečteno" />}<strong>{t.subject}</strong><div className="muted small">{t.tenantName} · {t.createdBy.name} · {t.categoryLabel}</div></> },
            { head: 'Priorita', cell: (t) => <Badge status={PRIO_CLASS[t.priority]} label={t.priorityLabel} /> },
            { head: 'Stav', cell: (t) => <Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /> },
            { head: 'Řeší', cell: (t) => <span className="small">{t.assignedTo?.name ?? '—'}</span> },
            { head: 'Poslední zpráva', cell: (t) => <span className="num small">{dateTime(t.lastMessageAt)}</span> },
          ]}
          mobile={(t) => ({ title: <>{t.unread && <span className="unread-dot" />}#{t.number} {t.subject}</>, meta: [<span key="a">{t.tenantName}</span>, <><Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /><span className="num">{dateTime(t.lastMessageAt)}</span></>] })}
        />
      )}
    </>
  );
}

interface DetailRes { ticket: Ticket; tenant: { _id: string; companyName: string; email: string; phone?: string; status: string } | null; messages: TicketMessage[]; admins: { id: string; name: string }[] }

export function SupportTicket() {
  const { id } = useParams();
  const { admin } = useAdmin();
  const toast = useToast();
  const { data, error, reload } = useApi<DetailRes>(`/admin/support/${id}`);
  const live = useLiveEvents('/admin/support/stream', (e) => { if (e.ticketId === id) void reload(); });
  const [body, setBody] = useState('');
  const [internal, setInternal] = useState(false);
  const [after, setAfter] = useState<'waiting_customer' | 'open' | 'resolved'>('waiting_customer');
  const [busy, setBusy] = useState(false);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const t = data.ticket;
  const patch = async (b: Record<string, unknown>) => {
    try {
      await api.patch(`/admin/support/${t.id}`, b);
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api.post(`/admin/support/${t.id}/messages`, { body, internal, ...(internal ? {} : { status: after }) });
      setBody('');
      await reload();
    } catch (e2) {
      toast(errorText(e2), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="crumbs"><Link to="/admin/podpora">Live podpora</Link> / #{t.number}</div>
      <PageHead eyebrow={`#${t.number} · ${t.categoryLabel}`} title={t.subject} actions={<LiveState on={live} />}>
        <div className="head-meta"><Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /><span className="small muted">{t.createdBy.name} · založeno {dateTime(t.createdAt)}</span></div>
      </PageHead>
      <div className="support-layout">
        <div>
          <Thread messages={data.messages} side="admin" />
          <form className={`composer ${internal ? 'internal' : ''}`} onSubmit={send}>
            <div className="seg compact" role="radiogroup" aria-label="Typ zprávy">
              <button type="button" role="radio" aria-checked={!internal} className={!internal ? 'on' : ''} onClick={() => setInternal(false)}>Odpověď zákazníkovi</button>
              <button type="button" role="radio" aria-checked={internal} className={internal ? 'on' : ''} onClick={() => setInternal(true)}>Interní poznámka</button>
            </div>
            <label className="sr-only" htmlFor="adm-reply">Zpráva</label>
            <textarea id="adm-reply" rows={4} maxLength={8000} placeholder={internal ? 'Poznámka uvidí jen tým podpory…' : 'Odpověď uvidí zákazník a dostane upozornění…'} value={body} onChange={(e) => setBody(e.target.value)} />
            <div className="composer-actions">
              {!internal && (
                <label className="small">Po odeslání:{' '}
                  <select className="small-select" value={after} onChange={(e) => setAfter(e.target.value as typeof after)}>
                    <option value="waiting_customer">Čeká na zákazníka</option><option value="open">Řeší se</option><option value="resolved">Vyřešeno</option>
                  </select>
                </label>
              )}
              <button className="btn" disabled={busy || !body.trim()}>{internal ? 'Uložit poznámku' : 'Odeslat odpověď'}</button>
            </div>
          </form>
        </div>
        <aside className="panel support-side">
          <h3>Firma</h3>
          {data.tenant ? (
            <div className="kv">
              <div>Název</div><div><Link to={`/admin/pronajmy/${data.tenant._id}`}>{data.tenant.companyName}</Link></div>
              <div>ID</div><div className="mono small">{data.tenant._id}</div>
              <div>E-mail</div><div className="small">{data.tenant.email}</div>
              {data.tenant.phone && <><div>Telefon</div><div className="small">{data.tenant.phone}</div></>}
              <div>Stav</div><div><Badge status={data.tenant.status} label={STATUS_LABEL[data.tenant.status]} /></div>
            </div>
          ) : <p className="muted small">Firma nenalezena</p>}
          <h3>Řešení</h3>
          <label className="field"><span>Stav</span>
            <select value={t.status} onChange={(e) => void patch({ status: e.target.value })}>
              {['new', 'open', 'waiting_customer', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{FILTERS.find((f) => f.id === s)?.label ?? (s === 'open' ? 'Řeší se' : s)}</option>)}
            </select>
          </label>
          <label className="field"><span>Priorita</span>
            <select value={t.priority} onChange={(e) => void patch({ priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          </label>
          <label className="field"><span>Řeší</span>
            <select value={t.assignedTo?.adminId ?? ''} onChange={(e) => void patch({ assignedTo: e.target.value || null })}>
              <option value="">Nepřiřazeno</option>
              {data.admins.map((a) => <option key={a.id} value={a.id}>{a.name}{a.id === admin?.id ? ' (já)' : ''}</option>)}
            </select>
          </label>
          <p className="small muted">Otevření konverzace a přílohy se zapisují do auditu (přístup do dat firmy).</p>
        </aside>
      </div>
    </>
  );
}
