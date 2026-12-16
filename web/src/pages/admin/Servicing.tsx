import { useState, type FormEvent } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Section, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { useAdmin } from '../../lib/adminAuth';
import { dateTime } from '../../lib/format';
import { useApi } from '../../lib/useApi';

// ================================================================ API klíče (3.12)

interface ApiKey {
  id: string; tenantId: string; tenantName: string | null; name: string; prefix: string; scopes: string[];
  createdBy: string; createdAt: string; expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null;
  state: 'active' | 'revoked' | 'expired';
}
interface KeysRes { items: ApiKey[]; scopes: { id: string; label: string }[] }
const KEY_STATE = { active: ['ok', 'Aktivní'], revoked: ['suspended', 'Zneplatněný'], expired: ['expired', 'Vypršel'] } as const;

export function ApiKeys() {
  const { admin } = useAdmin();
  const toast = useToast();
  const { data, error, reload } = useApi<KeysRes>('/admin/api-keys');
  const [create, setCreate] = useState(false);
  const [shown, setShown] = useState<{ key: string; name: string } | null>(null);
  const superadmin = admin?.role === 'superadmin';
  const revoke = async (k: ApiKey) => {
    try {
      await api.post(`/admin/api-keys/${k.id}/revoke`);
      toast('Klíč zneplatněn');
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  const label = (id: string) => data?.scopes.find((s) => s.id === id)?.label ?? id;
  return (
    <>
      <PageHead eyebrow="Platforma" title="API klíče" actions={superadmin ? <button className="btn" onClick={() => setCreate(true)}>Nový klíč</button> : undefined}>
        <p className="muted small">Klíče pro napojení účetních a mzdových systémů firem. Integrační API je jen pro čtení a vrací pouze data firmy, které klíč patří. Klíč se zobrazí jen jednou při vytvoření, uloží se pouze jeho otisk.</p>
      </PageHead>
      {error && <Alert kind="error">{error}</Alert>}
      {shown && (
        <Alert kind="warn">
          <strong>Klíč „{shown.name}“ – zkopírujte si ho teď, později už ho nelze zobrazit:</strong>
          <div className="mono key-reveal">{shown.key}</div>
          <div className="row-actions"><button className="btn secondary small" onClick={() => void navigator.clipboard.writeText(shown.key).then(() => toast('Zkopírováno'))}>Kopírovat</button><button className="btn ghost small" onClick={() => setShown(null)}>Hotovo</button></div>
        </Alert>
      )}
      {!data ? <Loading /> : (
        <DataTable
          rows={data.items}
          rowKey={(k) => k.id}
          empty="Zatím nebyl vytvořen žádný API klíč."
          columns={[
            { head: 'Název', cell: (k) => <><strong>{k.name}</strong><div className="muted small mono">{k.prefix}…</div></> },
            { head: 'Firma', cell: (k) => <><span>{k.tenantName ?? '—'}</span><div className="muted small mono">{k.tenantId}</div></> },
            { head: 'Rozsah', cell: (k) => <span className="small">{k.scopes.map(label).join(', ')}</span> },
            { head: 'Platnost', cell: (k) => <span className="small">{k.expiresAt ? `do ${dateTime(k.expiresAt)}` : 'bez omezení'}</span> },
            { head: 'Naposledy použit', cell: (k) => <span className="small num">{k.lastUsedAt ? dateTime(k.lastUsedAt) : 'nikdy'}</span> },
            { head: 'Stav', cell: (k) => <Badge status={KEY_STATE[k.state][0]} label={KEY_STATE[k.state][1]} /> },
            { head: '', cell: (k) => superadmin && k.state === 'active' ? <button className="btn ghost small" onClick={() => void revoke(k)}>Zneplatnit</button> : null },
          ]}
          mobile={(k) => ({ title: k.name, meta: [<><span>{k.tenantName}</span><Badge status={KEY_STATE[k.state][0]} label={KEY_STATE[k.state][1]} /></>] })}
        />
      )}
      <Section n="API" title="Jak klíč použít">
        <p className="small">Požadavek pošlete s hlavičkou <code className="mono">Authorization: Bearer &lt;klíč&gt;</code>. Dostupné endpointy (jen čtení, stránkování parametrem <code className="mono">after</code>, období <code className="mono">from</code>/<code className="mono">to</code>, max. 1 rok):</p>
        <ul className="small mono">
          <li>GET /api/v1/integration/projects</li>
          <li>GET /api/v1/integration/attendance</li>
          <li>GET /api/v1/integration/invoices</li>
          <li>GET /api/v1/integration/expenses</li>
        </ul>
      </Section>
      {create && data && <CreateKeyModal scopes={data.scopes} onClose={() => setCreate(false)} onCreated={(k) => { setCreate(false); setShown(k); void reload(); }} />}
    </>
  );
}

function CreateKeyModal({ scopes, onClose, onCreated }: { scopes: { id: string; label: string }[]; onClose: () => void; onCreated: (k: { key: string; name: string }) => void }) {
  const { data } = useApi<{ items: { tenantId: string; companyName: string; status: string }[] }>('/admin/tenants');
  const [tenantId, setTenantId] = useState('');
  const [name, setName] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [days, setDays] = useState('365');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ key: string; name: string }>('/admin/api-keys', { tenantId, name, scopes: sel, expiresDays: days ? Number(days) : null });
      onCreated(r);
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <Modal title="Nový API klíč" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <Field label="Firma">
          <select required value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
            <option value="">Vyberte firmu…</option>
            {data?.items.filter((t) => t.status === 'active').map((t) => <option key={t.tenantId} value={t.tenantId}>{t.companyName} ({t.tenantId})</option>)}
          </select>
        </Field>
        <Field label="Název" hint="Např. „Pohoda – účetní kancelář“"><input type="text" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Rozsah oprávnění">
          <div className="check-list">
            {scopes.map((s) => (
              <label key={s.id} className="check"><input type="checkbox" checked={sel.includes(s.id)} onChange={(e) => setSel(e.target.checked ? [...sel, s.id] : sel.filter((x) => x !== s.id))} /> {s.label}</label>
            ))}
          </div>
        </Field>
        <Field label="Platnost">
          <select value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="90">90 dní</option>
            <option value="365">1 rok</option>
            <option value="730">2 roky</option>
            <option value="">Bez omezení</option>
          </select>
        </Field>
        <div className="form-actions"><button className="btn" disabled={busy || !tenantId || !sel.length}>{busy ? 'Vytvářím…' : 'Vytvořit klíč'}</button></div>
      </form>
    </Modal>
  );
}

// ================================================================ servis: odstávky, verze, retence, platby

interface Window { id: string; from: string; to: string; message: string; readOnly: boolean; notified: boolean; createdBy: string; state: 'planned' | 'active' | 'finished' | 'cancelled' }
const WIN_STATE = { planned: ['warn', 'Naplánováno'], active: ['failed', 'Probíhá'], finished: ['ok', 'Dokončeno'], cancelled: ['suspended', 'Zrušeno'] } as const;
interface Releases {
  current: { version: string; gitSha: string | null; node: string };
  deployments: { version: string; gitSha: string | null; node: string; startedAt: string; host: string }[];
  changelog: { version: string; date: string | null; title: string | null; sections: { name: string; items: string[] }[] }[];
}
interface Retention { retentionDays: number; items: { tenantId: string; companyName: string; terminatedAt: string | null; retentionUntil: string | null; purgedAt: string | null; daysLeft: number | null }[] }
interface ProviderRes { active: string; requested: string; renewalLeadDays: number; providers: { id: string; label: string; configured: boolean; webhook: boolean }[] }

const localInput = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function Servicing() {
  const { admin } = useAdmin();
  const toast = useToast();
  const superadmin = admin?.role === 'superadmin';
  const win = useApi<{ items: Window[] }>('/admin/maintenance');
  const rel = useApi<Releases>('/admin/releases');
  const ret = useApi<Retention>('/admin/retention');
  const pay = useApi<ProviderRes>('/admin/payments/provider');
  const [plan, setPlan] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<string>, after: () => Promise<unknown>) => {
    setBusy(key);
    try {
      toast(await fn());
      await after();
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <PageHead eyebrow="Platforma" title="Servis a provoz">
        <p className="muted small">Plánované odstávky, nasazené verze, mazání dat po retenci a platební brána.</p>
      </PageHead>

      <Section n="01" title="Servisní odstávky" aside={superadmin ? <button className="btn small" onClick={() => setPlan(true)}>Naplánovat odstávku</button> : undefined}>
        <p className="muted small">Firmy uvidí upozornění v aplikaci 7 dní předem. V režimu „jen čtení“ nelze během odstávky ukládat změny; zaměstnanecká aplikace záznamy podrží v telefonu a odešle je po skončení.</p>
        {win.error && <Alert kind="error">{win.error}</Alert>}
        {!win.data ? <Loading /> : (
          <DataTable
            rows={win.data.items}
            rowKey={(w) => w.id}
            empty="Žádná odstávka nebyla naplánována."
            columns={[
              { head: 'Termín', cell: (w) => <span className="num">{dateTime(w.from)} – {dateTime(w.to)}</span> },
              { head: 'Zpráva', cell: (w) => <span className="small">{w.message}</span> },
              { head: 'Režim', cell: (w) => <span className="small">{w.readOnly ? 'Jen čtení' : 'Jen upozornění'}{w.notified ? ' · e-mail odeslán' : ''}</span> },
              { head: 'Stav', cell: (w) => <Badge status={WIN_STATE[w.state][0]} label={WIN_STATE[w.state][1]} /> },
              { head: '', cell: (w) => superadmin && (w.state === 'planned' || w.state === 'active') ? <button className="btn ghost small" disabled={!!busy} onClick={() => void run(w.id, async () => { await api.post(`/admin/maintenance/${w.id}/cancel`); return 'Odstávka zrušena'; }, win.reload)}>Zrušit</button> : null },
            ]}
            mobile={(w) => ({ title: `${dateTime(w.from)} – ${dateTime(w.to)}`, meta: [<><span>{w.message}</span><Badge status={WIN_STATE[w.state][0]} label={WIN_STATE[w.state][1]} /></>] })}
          />
        )}
      </Section>

      <Section n="02" title="Verze a historie nasazení">
        {!rel.data ? <Loading /> : (
          <>
            <div className="kv-line"><span>Aktuální verze</span><strong className="mono">{rel.data.current.version}</strong><span className="muted small mono">{rel.data.current.gitSha?.slice(0, 7) ?? ''} · Node {rel.data.current.node}</span></div>
            <DataTable
              rows={rel.data.deployments}
              rowKey={(d) => `${d.version}-${d.startedAt}`}
              empty="Zatím nebylo zaznamenáno žádné nasazení."
              columns={[
                { head: 'Nasazeno', cell: (d) => <span className="num">{dateTime(d.startedAt)}</span> },
                { head: 'Verze', cell: (d) => <span className="mono">{d.version}</span> },
                { head: 'Commit', cell: (d) => <span className="mono small">{d.gitSha?.slice(0, 7) ?? '—'}</span> },
                { head: 'Server', cell: (d) => <span className="small">{[d.host, `Node ${d.node}`].filter(Boolean).join(' · ')}</span> },
              ]}
              mobile={(d) => ({ title: d.version, meta: [<span>{dateTime(d.startedAt)}</span>] })}
            />
            <div className="changelog">
              {rel.data.changelog.slice(0, 6).map((c) => (
                <details key={c.version} open={c.version === rel.data!.current.version}>
                  <summary><span className="mono">{c.version}</span> {c.date && <span className="muted small">{c.date}</span>} {c.title && <strong>{c.title}</strong>}</summary>
                  {c.sections.map((s) => (
                    <div key={s.name}><div className="eyebrow">{s.name}</div><ul className="small">{s.items.map((i, n) => <li key={n}>{i}</li>)}</ul></div>
                  ))}
                </details>
              ))}
            </div>
          </>
        )}
      </Section>

      <Section n="03" title="Mazání dat po retenci" aside={superadmin ? <button className="btn secondary small" disabled={!!busy} onClick={() => void run('ret', async () => { const r = await api.post<{ purged: unknown[] }>('/admin/retention/run'); return r.purged.length ? `Smazána data ${r.purged.length} firem` : 'Žádná firma nemá uplynulou retenci'; }, ret.reload)}>{busy === 'ret' ? 'Spouštím…' : 'Spustit nyní'}</button> : undefined}>
        <p className="muted small">Ukončené pronájmy drží data {ret.data?.retentionDays ?? '…'} dní. Potom plánovač smaže provozní data, soubory a kontaktní údaje firmy. Zachová jen předplatné, platby a audit (zákonné účetní záznamy).</p>
        {!ret.data ? <Loading /> : (
          <DataTable
            rows={ret.data.items}
            rowKey={(t) => t.tenantId}
            empty="Žádný ukončený pronájem."
            columns={[
              { head: 'Firma', cell: (t) => <><strong>{t.companyName}</strong><div className="muted small mono">{t.tenantId}</div></> },
              { head: 'Ukončeno', cell: (t) => <span className="num">{dateTime(t.terminatedAt)}</span> },
              { head: 'Retence do', cell: (t) => <span className="num">{dateTime(t.retentionUntil)}</span> },
              { head: 'Stav', cell: (t) => t.purgedAt ? <Badge status="suspended" label={`Smazáno ${dateTime(t.purgedAt)}`} /> : <Badge status={(t.daysLeft ?? 0) <= 7 ? 'warn' : 'ok'} label={`Zbývá ${Math.max(t.daysLeft ?? 0, 0)} dní`} /> },
            ]}
            mobile={(t) => ({ title: t.companyName, meta: [<span>{t.purgedAt ? 'smazáno' : `zbývá ${t.daysLeft} dní`}</span>] })}
          />
        )}
      </Section>

      <Section n="04" title="Platby a automatická obnova" aside={superadmin ? <button className="btn secondary small" disabled={!!busy} onClick={() => void run('ren', async () => { const r = await api.post<{ created: number }>('/admin/payments/renewal/run'); return `Vystaveno ${r.created} obnovovacích plateb`; }, pay.reload)}>{busy === 'ren' ? 'Spouštím…' : 'Vystavit obnovy nyní'}</button> : undefined}>
        <p className="muted small">U předplatných s automatickou obnovou se {pay.data?.renewalLeadDays ?? 14} dní před koncem vystaví platba za další období a firma dostane e-mail s platebními údaji. Po úhradě (ručně v detailu firmy nebo notifikací brány) se předplatné prodlouží samo.</p>
        {!pay.data ? <Loading /> : (
          <>
            {pay.data.requested !== pay.data.active && <Alert kind="warn">Požadovaná brána „{pay.data.requested}“ není k dispozici – používá se {pay.data.active}.</Alert>}
            <DataTable
              rows={pay.data.providers}
              rowKey={(p) => p.id}
              columns={[
                { head: 'Způsob platby', cell: (p) => <><strong>{p.label}</strong><div className="muted small mono">{p.id}</div></> },
                { head: 'Nastavení', cell: (p) => <Badge status={p.configured ? 'ok' : 'warn'} label={p.configured ? 'Nastaveno' : 'Chybí přístupy'} /> },
                { head: 'Párování', cell: (p) => <span className="small">{p.webhook ? 'Automaticky (notifikace brány)' : 'Ručně podle variabilního symbolu'}</span> },
                { head: '', cell: (p) => p.id === pay.data!.active ? <Badge status="ok" label="Aktivní" /> : null },
              ]}
              mobile={(p) => ({ title: p.label, meta: [<span>{p.configured ? 'nastaveno' : 'chybí přístupy'}</span>] })}
            />
            {!pay.data.providers.find((p) => p.id === pay.data!.active)?.configured && <Alert kind="warn">Pro QR platby nastavte na serveru proměnnou <span className="mono">PLATFORM_IBAN</span> (a volitelně <span className="mono">PLATFORM_ACCOUNT_NAME</span>).</Alert>}
          </>
        )}
      </Section>

      {plan && <PlanModal onClose={() => setPlan(false)} onDone={() => { setPlan(false); void win.reload(); }} />}
    </>
  );
}

function PlanModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setHours(22, 0, 0, 0);
  const [from, setFrom] = useState(localInput(start));
  const [to, setTo] = useState(localInput(new Date(start.getTime() + 2 * 3_600_000)));
  const [message, setMessage] = useState('Aktualizace platformy na novou verzi.');
  const [readOnly, setReadOnly] = useState(true);
  const [notify, setNotify] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.post<{ notifiedTenants: number }>('/admin/maintenance', { from: new Date(from).toISOString(), to: new Date(to).toISOString(), message, readOnly, notify });
      toast(notify ? `Odstávka naplánována, upozorněno ${r.notifiedTenants} firem` : 'Odstávka naplánována');
      onDone();
    } catch (e2) {
      setErr(errorText(e2));
      setBusy(false);
    }
  };
  return (
    <Modal title="Naplánovat servisní odstávku" onClose={onClose}>
      {err && <Alert kind="error">{err}</Alert>}
      <form onSubmit={submit}>
        <div className="form-row">
          <Field label="Začátek"><input type="datetime-local" required value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Konec" hint="Nejvýše 48 hodin"><input type="datetime-local" required value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Field label="Zpráva pro firmy"><textarea required minLength={5} maxLength={500} rows={3} value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> Během odstávky jen čtení (změny se odmítnou)</label>
        <label className="check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Poslat e-mail všem aktivním firmám</label>
        <div className="form-actions"><button className="btn" disabled={busy}>{busy ? 'Ukládám…' : 'Naplánovat'}</button></div>
      </form>
    </Modal>
  );
}
