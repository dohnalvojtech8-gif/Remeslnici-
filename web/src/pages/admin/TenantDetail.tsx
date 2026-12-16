import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import { api, download, errorText } from '../../lib/api';
import { date, dateTime, daysUntil, HISTORY_LABEL, MODULE_LABEL, money, ROLE_LABEL, toInputDate } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import { actionLabel } from './Dashboard';
import type { Plan } from './TenantWizard';

interface Detail {
  tenant: {
    _id: string; companyName: string; ico: string; dic?: string; address: { street: string; city: string; zip: string; country: string };
    contactName: string; email: string; phone: string; status: string; createdAt: string; activatedAt?: string; suspendedAt?: string; terminatedAt?: string; retentionUntil?: string;
    branding: { displayName: string; logoUrl?: string; primaryColor: string; accentColor: string }; modules: string[]; limits: { employees: number; projects: number; storageMb: number };
    defaultRole: string; marketingConsent: boolean; reminderOffsets?: number[] | null;
  };
  subscription: null | {
    planCode: string; billingPeriod: 'monthly' | 'yearly'; startsAt: string; expiresAt: string; autoRenew: boolean; monthlyRevenue: number;
    pricing: { monthlyPrice: number; yearlyPrice: number; discountPercent: number; oneTimeFee: number; trialEndsAt?: string | null; priceValidFrom?: string | null; priceValidTo?: string | null; licensedEmployees: number };
  };
  plan: Plan | null;
  stats: { employees: number; activeProjects: number; storageMb: number; unpaidPayments: number; lastLoginAt: string | null };
  owner: { email: string; name: string; createdAt: string } | null;
  activation: { status: string; activatedAt: string | null; license: { _id: string; status: string; keyHint: string; createdAt: string } | null };
}

type Tab = 'overview' | 'subscription' | 'history' | 'licenses' | 'payments' | 'logins' | 'emails' | 'audit';

export function TenantDetail() {
  const { id } = useParams();
  const toast = useToast();
  const { data, error, loading, reload } = useApi<Detail>(`/admin/tenants/${id}`);
  const [tab, setTab] = useState<Tab>('overview');
  const [modal, setModal] = useState<null | 'edit' | 'config' | 'suspend' | 'terminate' | 'license'>(null);
  const [newKey, setNewKey] = useState<{ licenseId: string; key: string; activationUrl: string } | null>(null);

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      setModal(null);
      await reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };

  if (loading && !data) return <Loading />;
  if (error) return <Alert kind="error">{error}</Alert>;
  if (!data) return null;
  const t = data.tenant;
  const s = data.subscription;
  const left = daysUntil(s?.expiresAt);

  return (
    <>
      <PageHead
        eyebrow={`Pronájem · ${t._id}`}
        title={t.companyName}
        actions={
          <>
            {t.status === 'suspended' ? (
              <button className="btn" onClick={() => void act(() => api.post(`/admin/tenants/${t._id}/restore`, { notify: true }), 'Pronájem obnoven')}>Obnovit</button>
            ) : t.status !== 'terminated' && <button className="btn secondary" onClick={() => setModal('suspend')}>Pozastavit</button>}
            <button className="btn secondary" onClick={() => setModal('edit')}>Upravit údaje</button>
            <button className="btn secondary" onClick={() => setModal('config')}>Konfigurace</button>
            <button className="btn ghost" onClick={() => download('GET', `/admin/tenants/${t._id}/export`, `export-${t._id}.json`).catch((e) => toast(errorText(e), 'error'))}>Export dat</button>
          </>
        }
      >
        <div style={{ marginTop: 8, display: 'flex', gap: 16, flexWrap: 'wrap' }} className="small">
          <Badge status={t.status} />
          <span className="muted">IČO {t.ico}</span>
          <span className="muted">Vytvořeno {date(t.createdAt)}</span>
        </div>
      </PageHead>

      {t.status === 'terminated' && <Alert kind="warn">Pronájem byl ukončen {date(t.terminatedAt)}. Data jsou uchována do {date(t.retentionUntil)} dle retenčních pravidel.</Alert>}

      <div className="split">
        <div>
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            items={[
              { id: 'overview', label: 'Profil' },
              { id: 'subscription', label: 'Předplatné a cena' },
              { id: 'history', label: 'Historie' },
              { id: 'licenses', label: 'Licence a aktivace' },
              { id: 'payments', label: 'Platby' },
              { id: 'logins', label: 'Přihlášení' },
              { id: 'emails', label: 'E-maily' },
              { id: 'audit', label: 'Audit' },
            ]}
          />
          {tab === 'overview' && <Overview d={data} />}
          {tab === 'subscription' && <SubscriptionTab d={data} onDone={(m) => { toast(m); void reload(); }} />}
          {tab === 'history' && <HistoryTab id={t._id} />}
          {tab === 'licenses' && <LicensesTab id={t._id} activated={!!t.activatedAt} onNew={() => setModal('license')} />}
          {tab === 'payments' && <PaymentsTab id={t._id} onChange={() => void reload()} />}
          {tab === 'logins' && <LoginsTab id={t._id} />}
          {tab === 'emails' && <EmailsTab id={t._id} />}
          {tab === 'audit' && <AuditTab id={t._id} />}
        </div>

        <aside className="panel rule-top" aria-label="Souhrn pronájmu">
          <div className="stat-label">Platnost do</div>
          <div className="stat-value" style={{ color: left !== null && left <= 14 ? (left < 0 ? 'var(--error)' : 'var(--warn)') : undefined }}>{date(s?.expiresAt)}</div>
          <div className="stat-note">{left === null ? '' : left >= 0 ? `zbývá ${left} dní` : `vypršelo před ${-left} dny`}</div>
          <div className="kv small" style={{ marginTop: 20 }}>
            <div>Tarif</div><div>{data.plan?.name ?? s?.planCode}</div>
            <div>Období</div><div>{s?.billingPeriod === 'yearly' ? 'Roční' : 'Měsíční'}</div>
            <div>MRR</div><div className="num">{money(s?.monthlyRevenue)}</div>
            <div>Aktivace</div><div>{data.activation.activatedAt ? dateTime(data.activation.activatedAt) : <Badge status="pending_activation" />}</div>
            <div>Majitel</div><div>{data.owner ? <>{data.owner.name}<div className="muted">{data.owner.email}</div></> : '—'}</div>
            <div>Zaměstnanci</div><div className="num">{data.stats.employees} / {s?.pricing.licensedEmployees}</div>
            <div>Aktivní projekty</div><div className="num">{data.stats.activeProjects}</div>
            <div>Úložiště</div><div className="num">{data.stats.storageMb} / {t.limits.storageMb} MB</div>
            <div>Poslední přihlášení</div><div>{dateTime(data.stats.lastLoginAt)}</div>
            <div>Neuhrazené platby</div><div className="num" style={{ color: data.stats.unpaidPayments ? 'var(--error)' : undefined }}>{data.stats.unpaidPayments}</div>
          </div>
          {t.status !== 'terminated' && <button className="btn danger secondary small" style={{ marginTop: 24 }} onClick={() => setModal('terminate')}>Bezpečně ukončit pronájem</button>}
        </aside>
      </div>

      {modal === 'edit' && <EditModal d={data} onClose={() => setModal(null)} onSave={(body) => act(() => api.patch(`/admin/tenants/${t._id}`, body), 'Údaje uloženy')} />}
      {modal === 'config' && <ConfigModal d={data} onClose={() => setModal(null)} onSave={(body) => act(() => api.put(`/admin/tenants/${t._id}/config`, body), 'Konfigurace uložena')} />}
      {modal === 'suspend' && <ReasonModal title="Pozastavit pronájem" note="Přístup firmy bude zablokován a přihlášení uživatelé odhlášeni. Data zůstanou zachována." cta="Pozastavit" onClose={() => setModal(null)} onSubmit={(reason, notify) => act(() => api.post(`/admin/tenants/${t._id}/suspend`, { reason, notify }), 'Pronájem pozastaven')} />}
      {modal === 'terminate' && <TerminateModal name={t.companyName} onClose={() => setModal(null)} onSubmit={(reason, confirmCompanyName) => act(() => api.post(`/admin/tenants/${t._id}/terminate`, { reason, confirmCompanyName }), 'Pronájem ukončen')} />}
      {modal === 'license' && (
        <Modal title="Vygenerovat novou licenci" onClose={() => { setModal(null); setNewKey(null); }}>
          {newKey ? (
            <>
              <Alert kind="ok">Nová licence {newKey.licenseId} vystavena. Předchozí nepoužité klíče byly zneplatněny.</Alert>
              <Field label="Aktivační klíč (zobrazen pouze nyní)"><div className="keybox">{newKey.key}</div></Field>
              <button className="btn secondary" onClick={() => download('POST', `/admin/tenants/${t._id}/install-package/pdf`, `instalace-${t._id}.pdf`, { key: newKey.key })}>Stáhnout PDF návod</button>
            </>
          ) : (
            <NewLicense onSubmit={async (sendEmail) => {
              try {
                const r = await api.post<{ license: typeof newKey }>(`/admin/tenants/${t._id}/licenses`, { sendEmail });
                setNewKey(r.license);
                void reload();
              } catch (e) {
                toast(errorText(e), 'error');
              }
            }} />
          )}
        </Modal>
      )}
    </>
  );
}

function NewLicense({ onSubmit }: { onSubmit: (sendEmail: boolean) => void }) {
  const [sendEmail, setSendEmail] = useState(true);
  return (
    <>
      <p>Dosavadní nepoužité aktivační klíče tohoto pronájmu budou zneplatněny.</p>
      <label className="check"><input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} /> Odeslat zákazníkovi aktivační instrukce</label>
      <div className="form-actions"><button className="btn" onClick={() => onSubmit(sendEmail)}>Vygenerovat licenci</button></div>
    </>
  );
}

function Overview({ d }: { d: Detail }) {
  const t = d.tenant;
  return (
    <div className="grid cols-2">
      <div>
        <h3 style={{ marginBottom: 12 }}>Firma</h3>
        <div className="kv">
          <div>Název</div><div>{t.companyName}</div>
          <div>IČO / DIČ</div><div className="num">{t.ico}{t.dic ? ` / ${t.dic}` : ''}</div>
          <div>Adresa</div><div>{t.address.street}, {t.address.zip} {t.address.city}, {t.address.country}</div>
          <div>Kontaktní osoba</div><div>{t.contactName}</div>
          <div>E-mail</div><div><a href={`mailto:${t.email}`}>{t.email}</a></div>
          <div>Telefon</div><div>{t.phone}</div>
          <div>Obchodní sdělení</div><div>{t.marketingConsent ? 'Souhlas udělen' : 'Bez souhlasu'}</div>
        </div>
      </div>
      <div>
        <h3 style={{ marginBottom: 12 }}>Konfigurace</h3>
        <div className="kv">
          <div>Název v aplikaci</div><div>{t.branding.displayName}</div>
          <div>Barvy</div><div><span style={{ display: 'inline-block', width: 18, height: 18, background: t.branding.primaryColor, verticalAlign: -4, marginRight: 6 }} /><span style={{ display: 'inline-block', width: 18, height: 18, background: t.branding.accentColor, verticalAlign: -4, marginRight: 6 }} /><span className="mono">{t.branding.primaryColor} {t.branding.accentColor}</span></div>
          <div>Moduly</div><div>{t.modules.length ? t.modules.map((m) => MODULE_LABEL[m] ?? m).join(', ') : '—'}</div>
          <div>Limity</div><div className="num">{t.limits.employees} zaměstnanců · {t.limits.projects} projektů · {t.limits.storageMb} MB</div>
          <div>Výchozí role</div><div>{ROLE_LABEL[t.defaultRole]}</div>
          <div>Upomínky</div><div>{t.reminderOffsets?.length ? `${t.reminderOffsets.join(', ')} dní (individuální)` : 'Globální nastavení'}</div>
        </div>
      </div>
    </div>
  );
}

function SubscriptionTab({ d, onDone }: { d: Detail; onDone: (m: string) => void }) {
  const s = d.subscription!;
  const plans = useApi<{ items: Plan[] }>('/admin/plans');
  const [err, setErr] = useState<string | null>(null);
  const [p, setP] = useState({
    monthlyPrice: s.pricing.monthlyPrice, yearlyPrice: s.pricing.yearlyPrice, discountPercent: s.pricing.discountPercent, oneTimeFee: s.pricing.oneTimeFee,
    licensedEmployees: s.pricing.licensedEmployees, priceValidFrom: toInputDate(s.pricing.priceValidFrom), priceValidTo: toInputDate(s.pricing.priceValidTo),
    trialEndsAt: toInputDate(s.pricing.trialEndsAt), billingPeriod: s.billingPeriod, autoRenew: s.autoRenew, note: '',
  });
  const [plan, setPlan] = useState({ planCode: '', applyPlanPrices: false, notify: true });
  const [ext, setExt] = useState({ mode: 'months', months: 12, until: '', notify: true, note: '' });
  const [shortenTo, setShortenTo] = useState('');
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setErr(null);
    try {
      await fn();
      onDone(msg);
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const dt = (v: string) => (v ? new Date(v).toISOString() : null);
  return (
    <>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="section-head"><span className="n">A</span><h3>Individuální cena</h3></div>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api.put(`/admin/tenants/${d.tenant._id}/pricing`, { ...p, priceValidFrom: dt(p.priceValidFrom), priceValidTo: dt(p.priceValidTo), trialEndsAt: dt(p.trialEndsAt), note: p.note || undefined }), 'Cena uložena a zapsána do historie'); }}>
        <div className="form-row">
          <Field label="Měsíční cena (Kč)"><input type="number" min={0} value={p.monthlyPrice} onChange={(e) => setP({ ...p, monthlyPrice: Number(e.target.value) })} /></Field>
          <Field label="Roční cena (Kč)"><input type="number" min={0} value={p.yearlyPrice} onChange={(e) => setP({ ...p, yearlyPrice: Number(e.target.value) })} /></Field>
          <Field label="Sleva (%)"><input type="number" min={0} max={100} value={p.discountPercent} onChange={(e) => setP({ ...p, discountPercent: Number(e.target.value) })} /></Field>
          <Field label="Jednorázový poplatek"><input type="number" min={0} value={p.oneTimeFee} onChange={(e) => setP({ ...p, oneTimeFee: Number(e.target.value) })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Licencovaných zaměstnanců"><input type="number" min={1} value={p.licensedEmployees} onChange={(e) => setP({ ...p, licensedEmployees: Number(e.target.value) })} /></Field>
          <Field label="Cena platí od"><input type="date" value={p.priceValidFrom} onChange={(e) => setP({ ...p, priceValidFrom: e.target.value })} /></Field>
          <Field label="Cena platí do"><input type="date" value={p.priceValidTo} onChange={(e) => setP({ ...p, priceValidTo: e.target.value })} /></Field>
          <Field label="Zkušební období do"><input type="date" value={p.trialEndsAt} onChange={(e) => setP({ ...p, trialEndsAt: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Fakturační období">
            <select value={p.billingPeriod} onChange={(e) => setP({ ...p, billingPeriod: e.target.value as 'monthly' | 'yearly' })}><option value="monthly">Měsíční</option><option value="yearly">Roční</option></select>
          </Field>
          <Field label="Poznámka do historie"><input type="text" value={p.note} onChange={(e) => setP({ ...p, note: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={p.autoRenew} onChange={(e) => setP({ ...p, autoRenew: e.target.checked })} /> Automatické obnovování</label>
        <div className="form-actions"><button className="btn">Uložit cenu</button></div>
      </form>

      <div className="grid cols-2" style={{ marginTop: 32 }}>
        <div>
          <div className="section-head"><span className="n">B</span><h3>Prodloužit</h3></div>
          <div className="form-row">
            <Field label="Způsob">
              <select value={ext.mode} onChange={(e) => setExt({ ...ext, mode: e.target.value })}><option value="months">O měsíce</option><option value="until">Do data</option></select>
            </Field>
            {ext.mode === 'months'
              ? <Field label="Měsíců"><input type="number" min={1} value={ext.months} onChange={(e) => setExt({ ...ext, months: Number(e.target.value) })} /></Field>
              : <Field label="Nové datum"><input type="date" value={ext.until} onChange={(e) => setExt({ ...ext, until: e.target.value })} /></Field>}
          </div>
          <label className="check"><input type="checkbox" checked={ext.notify} onChange={(e) => setExt({ ...ext, notify: e.target.checked })} /> Informovat zákazníka e-mailem</label>
          <button className="btn" onClick={() => void run(() => api.post(`/admin/tenants/${d.tenant._id}/extend`, ext.mode === 'months' ? { months: ext.months, notify: ext.notify } : { until: dt(ext.until), notify: ext.notify }), 'Předplatné prodlouženo')}>Prodloužit</button>
        </div>
        <div>
          <div className="section-head"><span className="n">C</span><h3>Zkrátit</h3></div>
          <Field label="Nové datum expirace"><input type="date" value={shortenTo} onChange={(e) => setShortenTo(e.target.value)} /></Field>
          <button className="btn secondary" disabled={!shortenTo} onClick={() => void run(() => api.post(`/admin/tenants/${d.tenant._id}/shorten`, { until: dt(shortenTo) }), 'Předplatné zkráceno')}>Zkrátit</button>
        </div>
      </div>

      <div style={{ marginTop: 32 }}>
        <div className="section-head"><span className="n">D</span><h3>Změnit tarif</h3><span className="aside muted small">aktuálně {d.plan?.name}</span></div>
        <div className="form-row">
          <Field label="Nový tarif">
            <select value={plan.planCode} onChange={(e) => setPlan({ ...plan, planCode: e.target.value })}>
              <option value="">Vyberte…</option>
              {plans.data?.items.filter((x) => x.active && x.code !== s.planCode).map((x) => <option key={x.code} value={x.code}>{x.name} · {money(x.monthlyPrice)}/měs.</option>)}
            </select>
          </Field>
        </div>
        <label className="check"><input type="checkbox" checked={plan.applyPlanPrices} onChange={(e) => setPlan({ ...plan, applyPlanPrices: e.target.checked })} /> Převzít ceny a limity nového tarifu (jinak zůstane individuální cena)</label>
        <label className="check"><input type="checkbox" checked={plan.notify} onChange={(e) => setPlan({ ...plan, notify: e.target.checked })} /> Informovat zákazníka e-mailem</label>
        <button className="btn" disabled={!plan.planCode} onClick={() => void run(() => api.post(`/admin/tenants/${d.tenant._id}/change-plan`, plan), 'Tarif změněn')}>Změnit tarif</button>
      </div>
    </>
  );
}

interface HistoryItem { _id: string; seq: number; type: string; at: string; actor: { kind: string; email?: string }; data: Record<string, unknown>; note?: string; hash: string }

function describe(h: HistoryItem): string {
  const d = h.data as Record<string, never>;
  switch (h.type) {
    case 'extended':
    case 'shortened':
      return `${date(d.from)} → ${date(d.to)}`;
    case 'plan_changed':
      return `${d.from} → ${d.to}`;
    case 'price_changed': {
      const b = d.before as Record<string, number>;
      const a = d.after as Record<string, number>;
      const ch = ['monthlyPrice', 'yearlyPrice', 'discountPercent', 'oneTimeFee', 'licensedEmployees', 'billingPeriod'].filter((k) => b?.[k] !== a?.[k]).map((k) => `${k}: ${b?.[k]} → ${a?.[k]}`);
      return ch.join(' · ') || 'beze změny hodnot';
    }
    case 'payment_received':
    case 'payment_unpaid':
      return money(d.amount as number);
    case 'suspended':
      return String(d.reason ?? '');
    case 'created':
      return `${d.planCode}, do ${date(d.expiresAt)}`;
    default:
      return '';
  }
}

function HistoryTab({ id }: { id: string }) {
  const { data, reload } = useApi<{ items: HistoryItem[]; integrity: { valid: boolean; count: number; brokenAtSeq?: number } }>(`/admin/tenants/${id}/history`);
  const [note, setNote] = useState('');
  const toast = useToast();
  if (!data) return <Loading />;
  return (
    <>
      <Alert kind={data.integrity.valid ? 'ok' : 'error'}>
        {data.integrity.valid ? `Integrita historie ověřena (${data.integrity.count} záznamů, řetězec hashů je neporušený).` : `Historie byla narušena u záznamu č. ${data.integrity.brokenAtSeq}!`}
      </Alert>
      <ul className="timeline">
        {data.items.map((h) => (
          <li key={h._id} className={['suspended', 'expired', 'payment_unpaid', 'terminated'].includes(h.type) ? 'red' : ['activated', 'payment_received', 'restored'].includes(h.type) ? 'green' : h.type === 'manual' ? 'copper' : ''}>
            <div className="when">#{h.seq} · {dateTime(h.at)} · {h.actor.email ?? (h.actor.kind === 'system' ? 'systém' : h.actor.kind)}</div>
            <strong>{HISTORY_LABEL[h.type] ?? h.type}</strong> <span className="small">{describe(h)}</span>
            {h.note && <div className="small muted">„{h.note}“</div>}
          </li>
        ))}
      </ul>
      <div className="section-head" style={{ marginTop: 16 }}><h3>Ruční záznam</h3></div>
      <div style={{ display: 'flex', gap: 8 }}>
        <input type="text" placeholder="Popis administrátorského zásahu" value={note} onChange={(e) => setNote(e.target.value)} />
        <button className="btn" disabled={note.trim().length < 3} onClick={async () => {
          try {
            await api.post(`/admin/tenants/${id}/history/note`, { note });
            setNote('');
            void reload();
          } catch (e) {
            toast(errorText(e), 'error');
          }
        }}>Zapsat</button>
      </div>
    </>
  );
}

const EVENT_LABEL: Record<string, string> = {
  license_issued: 'Licence vystavena', license_revoked: 'Licence zneplatněna', verify_ok: 'Klíč ověřen', verify_failed: 'Neplatný pokus o ověření',
  code_sent: 'Ověřovací kód odeslán', code_failed: 'Chybný ověřovací kód', activated: 'Prostředí aktivováno', rejected: 'Aktivace odmítnuta',
};

function LicensesTab({ id, activated, onNew }: { id: string; activated: boolean; onNew: () => void }) {
  const { data } = useApi<{ licenses: { _id: string; status: string; keyHint: string; createdAt: string; activatedAt?: string; revokedAt?: string; createdBy: string }[]; events: { _id: string; type: string; at: string; ip?: string; reason?: string; licenseId?: string }[] }>(`/admin/tenants/${id}/licenses`);
  if (!data) return <Loading />;
  return (
    <>
      <div className="section-head"><h3>Licence</h3><div className="aside">{!activated && <button className="btn small" onClick={onNew}>Vygenerovat novou licenci</button>}</div></div>
      <DataTable
        rows={data.licenses}
        rowKey={(r) => r._id}
        columns={[
          { head: 'ID', cell: (r) => <span className="mono">{r._id}</span> },
          { head: 'Klíč', cell: (r) => <span className="mono muted">…{r.keyHint}</span> },
          { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
          { head: 'Vytvořeno', cell: (r) => dateTime(r.createdAt) },
          { head: 'Aktivováno', cell: (r) => dateTime(r.activatedAt) },
        ]}
        mobile={(r) => ({ title: <span className="mono">{r._id}</span>, meta: [<><Badge status={r.status} /><span>{dateTime(r.createdAt)}</span></>] })}
      />
      <div className="section-head" style={{ marginTop: 32 }}><h3>Aktivační historie</h3></div>
      <ul className="timeline">
        {data.events.map((e) => (
          <li key={e._id} className={['verify_failed', 'code_failed', 'rejected'].includes(e.type) ? 'red' : e.type === 'activated' ? 'green' : ''}>
            <div className="when">{dateTime(e.at)}{e.ip ? ` · ${e.ip}` : ''}{e.licenseId ? ` · ${e.licenseId}` : ''}</div>
            {EVENT_LABEL[e.type] ?? e.type} {e.reason && <span className="muted small">({e.reason})</span>}
          </li>
        ))}
      </ul>
    </>
  );
}

function PaymentsTab({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, reload } = useApi<{ items: { _id: string; amount: number; dueDate: string; status: string; paidAt?: string; reference?: string; method?: string; note?: string }[] }>(`/admin/tenants/${id}/payments`);
  const toast = useToast();
  const [f, setF] = useState({ amount: '', dueDate: toInputDate(new Date()), status: 'paid', reference: '', method: 'převod' });
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast(msg);
      void reload();
      onChange();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  if (!data) return <Loading />;
  return (
    <>
      <DataTable
        rows={data.items}
        rowKey={(r) => r._id}
        empty="Zatím žádné platby"
        columns={[
          { head: 'Splatnost', cell: (r) => date(r.dueDate) },
          { head: 'Částka', num: true, cell: (r) => money(r.amount) },
          { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
          { head: 'Uhrazeno', cell: (r) => date(r.paidAt) },
          { head: 'VS / reference', cell: (r) => r.reference ?? '—' },
          {
            head: '', cell: (r) => r.status === 'unpaid' && (
              <div style={{ display: 'flex', gap: 4 }}>
                <button className="btn small" onClick={() => void run(() => api.post(`/admin/tenants/${id}/payments/${r._id}/paid`), 'Označeno jako uhrazené')}>Uhrazeno</button>
                <button className="btn secondary small" onClick={() => void run(() => api.post(`/admin/tenants/${id}/payments/${r._id}/remind`), 'Upomínka odeslána')}>Upomínka</button>
              </div>
            ),
          },
        ]}
        mobile={(r) => ({ title: money(r.amount), meta: [<><span>Splatnost {date(r.dueDate)}</span><Badge status={r.status} /></>] })}
      />
      <div className="section-head" style={{ marginTop: 32 }}><h3>Zaznamenat platbu</h3></div>
      <div className="form-row">
        <Field label="Částka (Kč)"><input type="number" min={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Splatnost"><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
        <Field label="Stav"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="paid">Uhrazeno</option><option value="unpaid">Neuhrazeno</option></select></Field>
        <Field label="Reference / VS"><input type="text" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
      </div>
      <button className="btn" disabled={!Number(f.amount)} onClick={() => void run(() => api.post(`/admin/tenants/${id}/payments`, { amount: Number(f.amount), dueDate: new Date(f.dueDate).toISOString(), status: f.status, reference: f.reference || undefined, method: f.method }), 'Platba zaznamenána')}>Zaznamenat</button>
    </>
  );
}

function LoginsTab({ id }: { id: string }) {
  const { data } = useApi<{ items: { _id: string; at: string; email: string; success: boolean; reason?: string; ip?: string }[] }>(`/admin/tenants/${id}/logins`);
  if (!data) return <Loading />;
  return (
    <DataTable
      rows={data.items}
      rowKey={(r) => r._id}
      empty="Zatím žádná přihlášení"
      columns={[
        { head: 'Čas', cell: (r) => dateTime(r.at) },
        { head: 'Uživatel', cell: (r) => r.email },
        { head: 'Výsledek', cell: (r) => <Badge status={r.success ? 'ok' : 'failed'} label={r.success ? 'Úspěch' : `Neúspěch${r.reason ? ` (${r.reason})` : ''}`} /> },
        { head: 'IP', cell: (r) => <span className="mono">{r.ip ?? '—'}</span> },
      ]}
      mobile={(r) => ({ title: r.email, meta: [<><span>{dateTime(r.at)}</span><Badge status={r.success ? 'ok' : 'failed'} label={r.success ? 'Úspěch' : 'Neúspěch'} /></>] })}
    />
  );
}

function EmailsTab({ id }: { id: string }) {
  const { data } = useApi<{ items: { _id: string; at: string; to: string; subject: string; status: string; error?: string; templateKey?: string }[] }>(`/admin/tenants/${id}/emails`);
  if (!data) return <Loading />;
  return (
    <DataTable
      rows={data.items}
      rowKey={(r) => r._id}
      empty="Zatím žádné e-maily"
      columns={[
        { head: 'Čas', cell: (r) => dateTime(r.at) },
        { head: 'Předmět', cell: (r) => <>{r.subject}<div className="muted small">{r.to}</div></> },
        { head: 'Stav', cell: (r) => <><Badge status={r.status} />{r.error && <div className="small" style={{ color: 'var(--error)' }}>{r.error}</div>}</> },
      ]}
      mobile={(r) => ({ title: r.subject, meta: [<><span>{dateTime(r.at)}</span><Badge status={r.status} /></>] })}
    />
  );
}

function AuditTab({ id }: { id: string }) {
  const { data } = useApi<{ items: { _id: string; at: string; action: string; actor: { email?: string; kind: string }; ip?: string }[] }>(`/admin/tenants/${id}/audit`);
  if (!data) return <Loading />;
  return (
    <ul className="timeline">
      {data.items.map((a) => (
        <li key={a._id}><div className="when">{dateTime(a.at)} · {a.actor.email ?? a.actor.kind}{a.ip ? ` · ${a.ip}` : ''}</div>{actionLabel(a.action)}</li>
      ))}
    </ul>
  );
}

function EditModal({ d, onClose, onSave }: { d: Detail; onClose: () => void; onSave: (b: unknown) => void }) {
  const t = d.tenant;
  const [f, setF] = useState({ companyName: t.companyName, ico: t.ico, dic: t.dic ?? '', contactName: t.contactName, email: t.email, phone: t.phone, ...t.address });
  return (
    <Modal title="Upravit údaje firmy" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave({ companyName: f.companyName, ico: f.ico, dic: f.dic || undefined, contactName: f.contactName, email: f.email, phone: f.phone, address: { street: f.street, city: f.city, zip: f.zip, country: f.country } }); }}>
        <Field label="Název"><input type="text" value={f.companyName} onChange={(e) => setF({ ...f, companyName: e.target.value })} /></Field>
        <div className="form-row">
          <Field label="IČO"><input type="text" value={f.ico} onChange={(e) => setF({ ...f, ico: e.target.value })} /></Field>
          <Field label="DIČ"><input type="text" value={f.dic} onChange={(e) => setF({ ...f, dic: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Ulice"><input type="text" value={f.street} onChange={(e) => setF({ ...f, street: e.target.value })} /></Field>
          <Field label="Město"><input type="text" value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
          <Field label="PSČ"><input type="text" value={f.zip} onChange={(e) => setF({ ...f, zip: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Kontaktní osoba"><input type="text" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></Field>
          <Field label="E-mail"><input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Telefon"><input type="text" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        </div>
        <div className="form-actions"><button type="button" className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn">Uložit</button></div>
      </form>
    </Modal>
  );
}

function ConfigModal({ d, onClose, onSave }: { d: Detail; onClose: () => void; onSave: (b: unknown) => void }) {
  const t = d.tenant;
  const [f, setF] = useState({ ...t.branding, logoUrl: t.branding.logoUrl ?? '', modules: t.modules, defaultRole: t.defaultRole, reminders: t.reminderOffsets?.join(', ') ?? '', marketingConsent: t.marketingConsent });
  return (
    <Modal title="Konfigurace prostředí" onClose={onClose}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const offs = f.reminders.trim() ? f.reminders.split(',').map((x) => Number(x.trim())).filter((x) => !Number.isNaN(x)) : null;
        onSave({ branding: { displayName: f.displayName, logoUrl: f.logoUrl, primaryColor: f.primaryColor, accentColor: f.accentColor }, modules: f.modules, defaultRole: f.defaultRole, reminderOffsets: offs, marketingConsent: f.marketingConsent });
      }}>
        <div className="form-row">
          <Field label="Název v aplikaci"><input type="text" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></Field>
          <Field label="URL loga"><input type="url" value={f.logoUrl} onChange={(e) => setF({ ...f, logoUrl: e.target.value })} /></Field>
        </div>
        <div className="form-row">
          <Field label="Hlavní barva"><input type="color" value={f.primaryColor} onChange={(e) => setF({ ...f, primaryColor: e.target.value.toUpperCase() })} /></Field>
          <Field label="Akcent"><input type="color" value={f.accentColor} onChange={(e) => setF({ ...f, accentColor: e.target.value.toUpperCase() })} /></Field>
          <Field label="Výchozí role"><select value={f.defaultRole} onChange={(e) => setF({ ...f, defaultRole: e.target.value })}>{['employee', 'lead', 'site_manager', 'admin'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></Field>
        </div>
        <h3 style={{ margin: '8px 0 12px' }}>Moduly (v rámci tarifu)</h3>
        <div className="form-row">
          {d.plan?.modules.map((m) => (
            <label key={m} className="check"><input type="checkbox" checked={f.modules.includes(m)} onChange={(e) => setF({ ...f, modules: e.target.checked ? [...f.modules, m] : f.modules.filter((x) => x !== m) })} /> {MODULE_LABEL[m] ?? m}</label>
          ))}
        </div>
        <Field label="Individuální intervaly upomínek (dny před expirací)" hint="Např. 30, 14, 7, 0, -1. Prázdné = globální nastavení."><input type="text" value={f.reminders} onChange={(e) => setF({ ...f, reminders: e.target.value })} /></Field>
        <label className="check"><input type="checkbox" checked={f.marketingConsent} onChange={(e) => setF({ ...f, marketingConsent: e.target.checked })} /> Souhlas s obchodními sděleními</label>
        <div className="form-actions"><button type="button" className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn">Uložit</button></div>
      </form>
    </Modal>
  );
}

function ReasonModal({ title, note, cta, onClose, onSubmit }: { title: string; note: string; cta: string; onClose: () => void; onSubmit: (reason: string, notify: boolean) => void }) {
  const [reason, setReason] = useState('');
  const [notify, setNotify] = useState(true);
  return (
    <Modal title={title} onClose={onClose}>
      <p>{note}</p>
      <Field label="Důvod"><input type="text" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <label className="check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Informovat zákazníka e-mailem</label>
      <div className="form-actions"><button className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn danger" disabled={reason.trim().length < 3} onClick={() => onSubmit(reason, notify)}>{cta}</button></div>
    </Modal>
  );
}

function TerminateModal({ name, onClose, onSubmit }: { name: string; onClose: () => void; onSubmit: (reason: string, confirm: string) => void }) {
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  return (
    <Modal title="Bezpečně ukončit pronájem" onClose={onClose}>
      <Alert kind="warn">Přístup firmy bude trvale zablokován. Data zůstanou uchována po dobu retenční lhůty, poté mohou být řízeně smazána.</Alert>
      <Field label="Důvod ukončení"><input type="text" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Field label={`Pro potvrzení napište název firmy: ${name}`}><input type="text" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></Field>
      <div className="form-actions"><button className="btn secondary" onClick={onClose}>Zrušit</button><button className="btn danger" disabled={confirm !== name || reason.trim().length < 3} onClick={() => onSubmit(reason, confirm)}>Ukončit pronájem</button></div>
    </Modal>
  );
}

