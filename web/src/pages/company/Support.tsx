import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, useToast } from '../../components/ui';
import { api, errorText, upload } from '../../lib/api';
import { dateTime } from '../../lib/format';
import { useLiveEvents } from '../../lib/live';
import { useApi } from '../../lib/useApi';

export interface Ticket {
  id: string; number: number; subject: string; category: string; categoryLabel: string; priority: string; priorityLabel: string;
  status: string; statusLabel: string; createdBy: { userId: string; name: string }; assignedTo: { adminId: string; name: string } | null;
  messageCount: number; lastMessageAt: string; createdAt: string; resolvedAt: string | null; unread: boolean; tenantId?: string; tenantName?: string;
}
export interface TicketMessage {
  id: string; author: { kind: 'user' | 'admin' | 'system'; id: string; name: string }; body: string; internal: boolean; at: string;
  attachments: { id: string; name: string; size: number; contentType: string; url?: string }[];
}

export const TICKET_STATUS_CLASS: Record<string, string> = { new: 'warn', open: 'issued', waiting_customer: 'pending_activation', resolved: 'ok', closed: 'skipped' };
export const CATEGORIES = [
  { id: 'question', label: 'Dotaz' }, { id: 'bug', label: 'Chyba v aplikaci' }, { id: 'billing', label: 'Fakturace a předplatné' },
  { id: 'feature', label: 'Návrh na zlepšení' }, { id: 'other', label: 'Jiné' },
];
export const PRIORITIES = [{ id: 'low', label: 'Nízká' }, { id: 'normal', label: 'Běžná' }, { id: 'high', label: 'Vysoká' }, { id: 'urgent', label: 'Naléhavá' }];

export const kb = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`);

export function LiveState({ on }: { on: boolean }) {
  return <span className={`live-state ${on ? 'on' : ''}`} title={on ? 'Nové zprávy se zobrazují okamžitě' : 'Spojení se obnovuje…'}>{on ? 'Živě' : 'Připojuji…'}</span>;
}

/** Živá podpora z pohledu firmy – seznam požadavků. */
export function Support() {
  const { data, error, reload } = useApi<{ items: Ticket[] }>('/company/support');
  const [creating, setCreating] = useState(false);
  const nav = useNavigate();
  const live = useLiveEvents('/company/support/stream', () => void reload());
  return (
    <>
      <PageHead eyebrow="Podpora" title="Live podpora" actions={<><LiveState on={live} /><button className="btn" onClick={() => setCreating(true)}>Nový požadavek</button></>}>
        <p className="muted small">Napište nám dotaz nebo nahlaste chybu. Odpovídá tým provozovatele platformy, odpověď uvidíte zde i v upozorněních.</p>
      </PageHead>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(t) => t.id}
          onRowClick={(t) => nav(`/firma/podpora/${t.id}`)}
          empty="Zatím jste podporu nekontaktovali."
          columns={[
            { head: '#', cell: (t) => <span className="mono">#{t.number}</span> },
            { head: 'Předmět', cell: (t) => <><strong>{t.subject}</strong>{t.unread && <span className="pill new-pill">Nová odpověď</span>}<div className="muted small">{t.categoryLabel} · {t.createdBy.name}</div></> },
            { head: 'Stav', cell: (t) => <Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /> },
            { head: 'Zpráv', num: true, cell: (t) => t.messageCount },
            { head: 'Poslední zpráva', cell: (t) => <span className="num small">{dateTime(t.lastMessageAt)}</span> },
          ]}
          mobile={(t) => ({ title: <>#{t.number} {t.subject}{t.unread && <span className="pill new-pill">Nová odpověď</span>}</>, meta: [<><Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /><span className="num">{dateTime(t.lastMessageAt)}</span></>] })}
        />
      )}
      {creating && <NewTicket onClose={() => setCreating(false)} onCreated={(id) => nav(`/firma/podpora/${id}`)} />}
    </>
  );
}

function NewTicket({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ subject: '', category: 'question', priority: 'normal', body: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const t = await api.post<Ticket>('/company/support', f);
      onCreated(t.id);
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <Modal title="Nový požadavek na podporu" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="Předmět"><input type="text" required minLength={3} maxLength={160} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="Typ"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
          <Field label="Naléhavost"><select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{PRIORITIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></Field>
        </div>
        <Field label="Popis" hint="Co se stalo, kde a kdy. Snímky obrazovky přiložíte v další zprávě."><textarea required rows={6} maxLength={8000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <div className="form-actions"><button className="btn" disabled={busy}>{busy ? 'Odesílám…' : 'Odeslat požadavek'}</button></div>
      </form>
    </Modal>
  );
}

export function Thread({ messages, side }: { messages: TicketMessage[]; side: 'company' | 'admin' }) {
  const end = useRef<HTMLDivElement>(null);
  return (
    <div className="chat" aria-live="polite">
      {messages.map((m) => {
        const mine = side === 'company' ? m.author.kind === 'user' : m.author.kind === 'admin';
        return (
          <div key={m.id} className={`msg ${m.author.kind} ${mine ? 'mine' : ''} ${m.internal ? 'internal' : ''}`}>
            <div className="msg-head"><strong>{m.author.kind === 'admin' && side === 'company' ? `${m.author.name} · podpora` : m.author.name}</strong>{m.internal && m.author.kind !== 'system' && <span className="pill">Interní poznámka</span>}<span className="num muted small">{dateTime(m.at)}</span></div>
            <div className="prewrap">{m.body}</div>
            {m.attachments.length > 0 && (
              <div className="msg-files">
                {m.attachments.map((a) => <a key={a.id} href={a.url ?? `/api/v1/company/files/${a.id}?download=1`} target="_blank" rel="noreferrer">📎 {a.name} <span className="muted small">({kb(a.size)})</span></a>)}
              </div>
            )}
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

/** Detail požadavku – konverzace se živou aktualizací. */
export function SupportDetail() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, reload } = useApi<{ ticket: Ticket; messages: TicketMessage[] }>(`/company/support/${id}`);
  const live = useLiveEvents('/company/support/stream', (e) => { if (e.ticketId === id) void reload(); });
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return <Loading />;
  const t = data.ticket;
  const closed = t.status === 'closed';
  const attach = async (list: FileList | null) => {
    if (!list) return;
    setBusy(true);
    try {
      for (const f of Array.from(list)) {
        const r = await upload<{ id: string; name: string }>(`/company/files?kind=ticket&id=${t.id}&category=attachment`, f);
        setFiles((x) => [...x, { id: r.id, name: r.name }]);
      }
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api.post(`/company/support/${t.id}/messages`, { body, attachments: files.map((f) => f.id) });
      setBody('');
      setFiles([]);
      await reload();
    } catch (e2) {
      toast(errorText(e2), 'error');
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    try {
      await api.post(`/company/support/${t.id}/close`);
      await reload();
      toast('Požadavek byl uzavřen');
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <>
      <div className="crumbs"><Link to="/firma/podpora">Podpora</Link> / #{t.number}</div>
      <PageHead
        eyebrow={`Požadavek #${t.number} · ${t.categoryLabel}`}
        title={t.subject}
        actions={<><LiveState on={live} />{!closed && <button className="btn secondary small" onClick={close}>Uzavřít požadavek</button>}</>}
      >
        <div className="head-meta"><Badge status={TICKET_STATUS_CLASS[t.status]} label={t.statusLabel} /><span className="small muted">Založil {t.createdBy.name} · {dateTime(t.createdAt)}{t.assignedTo ? ` · řeší ${t.assignedTo.name}` : ''}</span></div>
      </PageHead>
      <Thread messages={data.messages} side="company" />
      {closed ? (
        <Alert>Požadavek je uzavřený. Pokud potřebujete další pomoc, založte nový.</Alert>
      ) : (
        <form className="composer" onSubmit={send}>
          <label className="sr-only" htmlFor="reply">Odpověď</label>
          <textarea id="reply" rows={3} maxLength={8000} placeholder="Napište zprávu…" value={body} onChange={(e) => setBody(e.target.value)} />
          {files.length > 0 && <div className="msg-files">{files.map((f) => <span key={f.id} className="file-chip">📎 {f.name} <button type="button" className="link-btn" onClick={() => setFiles(files.filter((x) => x.id !== f.id))} aria-label={`Odebrat ${f.name}`}>×</button></span>)}</div>}
          <div className="composer-actions">
            <input ref={fileInput} type="file" multiple hidden accept="image/*,application/pdf,.txt,.csv,.xlsx,.docx" onChange={(e) => void attach(e.target.files)} />
            <button type="button" className="btn secondary small" disabled={busy} onClick={() => fileInput.current?.click()}>Přiložit soubor</button>
            <button className="btn" disabled={busy || !body.trim()}>Odeslat</button>
          </div>
        </form>
      )}
    </>
  );
}
