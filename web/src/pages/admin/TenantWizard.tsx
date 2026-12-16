import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Field, PageHead, useToast } from '../../components/ui';
import { api, download, errorText } from '../../lib/api';
import { MODULE_LABEL, money, ROLE_LABEL, toInputDate } from '../../lib/format';
import { useApi } from '../../lib/useApi';

export interface Plan {
  _id: string;
  code: string;
  name: string;
  monthlyPrice: number;
  yearlyPrice: number;
  modules: string[];
  limits: { employees: number; projects: number; storageMb: number };
  active: boolean;
}

const STEPS = ['Údaje firmy', 'Předplatné', 'Konfigurace', 'Licence', 'Instalační balíček', 'Odeslání'];

const emptyForm = {
  companyName: '',
  ico: '',
  dic: '',
  street: '',
  city: '',
  zip: '',
  country: 'Česká republika',
  contactName: '',
  email: '',
  phone: '',
  planCode: '',
  billingPeriod: 'monthly' as 'monthly' | 'yearly',
  durationMonths: 12,
  startsAt: toInputDate(new Date()),
  trialDays: 0,
  monthlyPrice: '',
  yearlyPrice: '',
  discountPercent: 0,
  oneTimeFee: 0,
  autoRenew: false,
  displayName: '',
  logoUrl: '',
  primaryColor: '#18232E',
  accentColor: '#B76B45',
  modules: [] as string[],
  employees: '',
  projects: '',
  storageMb: '',
  defaultRole: 'employee',
  marketingConsent: false,
};

interface Created { tenantId: string; license: { licenseId: string; key: string; activationUrl: string } }

function icoValid(ico: string) {
  if (!/^\d{8}$/.test(ico)) return false;
  let s = 0;
  for (let i = 0; i < 7; i++) s += Number(ico[i]) * (8 - i);
  const m = s % 11;
  return (m === 0 ? 1 : m === 1 ? 0 : 11 - m) === Number(ico[7]);
}

export function TenantWizard() {
  const toast = useToast();
  const plans = useApi<{ items: Plan[] }>('/admin/plans');
  const [step, setStep] = useState(0);
  const [f, setF] = useState(emptyForm);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [qr, setQr] = useState<{ activationQr: string; employeeAppQr: string; employeeAppUrl: string; companyUrl: string; activationUrl: string } | null>(null);
  const [sent, setSent] = useState<{ to: string; tenant_created: string; activation_instructions: string } | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const activePlans = plans.data?.items.filter((p) => p.active) ?? [];
  const plan = activePlans.find((p) => p.code === f.planCode);

  // Při výběru tarifu předvyplnit ceny, moduly a limity.
  useEffect(() => {
    if (!plan) return;
    setF((x) => ({
      ...x,
      monthlyPrice: String(plan.monthlyPrice),
      yearlyPrice: String(plan.yearlyPrice),
      modules: plan.modules,
      employees: String(plan.limits.employees),
      projects: String(plan.limits.projects),
      storageMb: String(plan.limits.storageMb),
    }));
  }, [plan?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  const validate = (): string | null => {
    if (step === 0) {
      if (!f.companyName.trim() || !f.contactName.trim() || !f.email.trim() || !f.phone.trim() || !f.street.trim() || !f.city.trim() || !f.zip.trim()) return 'Vyplňte všechny povinné údaje firmy';
      if (!icoValid(f.ico.trim())) return 'IČO není platné (8 číslic s kontrolním součtem)';
    }
    if (step === 1 && !f.planCode) return 'Vyberte tarif';
    return null;
  };

  const next = () => {
    const v = validate();
    setErr(v);
    if (!v) setStep((s) => s + 1);
  };

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const limits = { employees: Number(f.employees), projects: Number(f.projects), storageMb: Number(f.storageMb) };
      const r = await api.post<Created>('/admin/tenants', {
        companyName: f.companyName,
        ico: f.ico.trim(),
        dic: f.dic.trim() || undefined,
        address: { street: f.street, city: f.city, zip: f.zip, country: f.country },
        contactName: f.contactName,
        email: f.email,
        phone: f.phone,
        planCode: f.planCode,
        billingPeriod: f.billingPeriod,
        durationMonths: Number(f.durationMonths),
        startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : undefined,
        autoRenew: f.autoRenew,
        trialDays: Number(f.trialDays) || undefined,
        pricing: {
          monthlyPrice: Number(f.monthlyPrice),
          yearlyPrice: Number(f.yearlyPrice),
          discountPercent: Number(f.discountPercent),
          oneTimeFee: Number(f.oneTimeFee),
          licensedEmployees: limits.employees,
          limits,
        },
        branding: { displayName: f.displayName || f.companyName, logoUrl: f.logoUrl, primaryColor: f.primaryColor, accentColor: f.accentColor },
        modules: f.modules,
        defaultRole: f.defaultRole,
        marketingConsent: f.marketingConsent,
        sendEmail: false, // e-maily se odesílají v kroku 6
      });
      setCreated(r);
      setStep(3);
      toast('Pronájem vytvořen');
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (step === 4 && created && !qr) {
      api.post<typeof qr>(`/admin/tenants/${created.tenantId}/install-package/qr`, { key: created.license.key }).then(setQr).catch((e) => setErr(errorText(e)));
    }
  }, [step, created, qr]);

  const send = async () => {
    if (!created) return;
    setBusy(true);
    try {
      setSent(await api.post(`/admin/tenants/${created.tenantId}/install-package/send`, { key: created.license.key }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    toast('Zkopírováno do schránky');
  };

  return (
    <>
      <PageHead eyebrow="Pronájmy · Průvodce" title="Nový pronájem" actions={<Link className="btn ghost" to="/admin/pronajmy">Zpět na seznam</Link>} />
      <div className="steps" aria-label="Kroky průvodce">
        {STEPS.map((s, i) => (
          <div key={s} className={i === step ? 'current' : i < step ? 'done' : ''}><span className="n">{String(i + 1).padStart(2, '0')}</span>{s}</div>
        ))}
      </div>
      {err && <Alert kind="error">{err}</Alert>}

      {step === 0 && (
        <div className="panel">
          <div className="form-row">
            <Field label="Název společnosti *"><input type="text" value={f.companyName} onChange={(e) => set('companyName', e.target.value)} /></Field>
            <Field label="IČO *" error={f.ico.length === 8 && !icoValid(f.ico) ? 'Neplatné IČO' : undefined}><input type="text" inputMode="numeric" maxLength={8} value={f.ico} onChange={(e) => set('ico', e.target.value.replace(/\D/g, ''))} /></Field>
            <Field label="DIČ"><input type="text" placeholder="CZ12345678" value={f.dic} onChange={(e) => set('dic', e.target.value.toUpperCase())} /></Field>
          </div>
          <div className="form-row">
            <Field label="Ulice a číslo *"><input type="text" value={f.street} onChange={(e) => set('street', e.target.value)} /></Field>
            <Field label="Město *"><input type="text" value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
            <Field label="PSČ *"><input type="text" placeholder="460 01" value={f.zip} onChange={(e) => set('zip', e.target.value)} /></Field>
            <Field label="Země"><input type="text" value={f.country} onChange={(e) => set('country', e.target.value)} /></Field>
          </div>
          <div className="form-row">
            <Field label="Kontaktní osoba *"><input type="text" value={f.contactName} onChange={(e) => set('contactName', e.target.value)} /></Field>
            <Field label="E-mail *" hint="Na tento e-mail přijde aktivace a ověřovací kód"><input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /></Field>
            <Field label="Telefon *"><input type="text" placeholder="+420 777 123 456" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="panel">
          {!activePlans.length && <Alert kind="warn">Nejsou založeny žádné aktivní tarify. <Link to="/admin/nastaveni">Založte tarif v Nastavení.</Link></Alert>}
          <div className="form-row">
            <Field label="Tarif *">
              <select value={f.planCode} onChange={(e) => set('planCode', e.target.value)}>
                <option value="">Vyberte…</option>
                {activePlans.map((p) => <option key={p.code} value={p.code}>{p.name} · {money(p.monthlyPrice)}/měs.</option>)}
              </select>
            </Field>
            <Field label="Fakturační období">
              <select value={f.billingPeriod} onChange={(e) => set('billingPeriod', e.target.value as 'monthly' | 'yearly')}>
                <option value="monthly">Měsíční</option>
                <option value="yearly">Roční</option>
              </select>
            </Field>
            <Field label="Délka (měsíců)"><input type="number" min={1} max={120} value={f.durationMonths} onChange={(e) => set('durationMonths', Number(e.target.value))} /></Field>
            <Field label="Zahájení"><input type="date" value={f.startsAt} onChange={(e) => set('startsAt', e.target.value)} /></Field>
          </div>
          <div className="section-head" style={{ marginTop: 8 }}><span className="n">2.1</span><h3>Individuální cena</h3></div>
          <div className="form-row">
            <Field label="Měsíční cena (Kč)"><input type="number" min={0} value={f.monthlyPrice} onChange={(e) => set('monthlyPrice', e.target.value)} /></Field>
            <Field label="Roční cena (Kč)"><input type="number" min={0} value={f.yearlyPrice} onChange={(e) => set('yearlyPrice', e.target.value)} /></Field>
            <Field label="Sleva (%)"><input type="number" min={0} max={100} value={f.discountPercent} onChange={(e) => set('discountPercent', Number(e.target.value))} /></Field>
            <Field label="Jednorázový poplatek (Kč)"><input type="number" min={0} value={f.oneTimeFee} onChange={(e) => set('oneTimeFee', Number(e.target.value))} /></Field>
            <Field label="Zkušební období (dní)"><input type="number" min={0} max={365} value={f.trialDays} onChange={(e) => set('trialDays', Number(e.target.value))} /></Field>
          </div>
          <label className="check"><input type="checkbox" checked={f.autoRenew} onChange={(e) => set('autoRenew', e.target.checked)} /> Automatické obnovování</label>
        </div>
      )}

      {step === 2 && (
        <div className="panel">
          <div className="form-row">
            <Field label="Firemní název v aplikaci"><input type="text" placeholder={f.companyName} value={f.displayName} onChange={(e) => set('displayName', e.target.value)} /></Field>
            <Field label="URL loga" hint="https://… (PNG/SVG)"><input type="url" value={f.logoUrl} onChange={(e) => set('logoUrl', e.target.value)} /></Field>
            <Field label="Hlavní barva"><input type="color" value={f.primaryColor} onChange={(e) => set('primaryColor', e.target.value.toUpperCase())} /></Field>
            <Field label="Akcent"><input type="color" value={f.accentColor} onChange={(e) => set('accentColor', e.target.value.toUpperCase())} /></Field>
          </div>
          <div className="section-head"><span className="n">3.1</span><h3>Dostupné moduly</h3><span className="aside muted small">omezeno tarifem {plan?.name}</span></div>
          <div className="form-row">
            {plan?.modules.map((m) => (
              <label key={m} className="check">
                <input type="checkbox" checked={f.modules.includes(m)} onChange={(e) => set('modules', e.target.checked ? [...f.modules, m] : f.modules.filter((x) => x !== m))} /> {MODULE_LABEL[m] ?? m}
              </label>
            ))}
            {!plan?.modules.length && <p className="muted">Tarif neobsahuje žádné moduly.</p>}
          </div>
          <div className="section-head"><span className="n">3.2</span><h3>Limity a výchozí role</h3></div>
          <div className="form-row">
            <Field label="Licencovaných zaměstnanců"><input type="number" min={1} value={f.employees} onChange={(e) => set('employees', e.target.value)} /></Field>
            <Field label="Max. projektů"><input type="number" min={0} value={f.projects} onChange={(e) => set('projects', e.target.value)} /></Field>
            <Field label="Úložiště (MB)"><input type="number" min={0} value={f.storageMb} onChange={(e) => set('storageMb', e.target.value)} /></Field>
            <Field label="Výchozí role nových uživatelů">
              <select value={f.defaultRole} onChange={(e) => set('defaultRole', e.target.value)}>
                {['employee', 'lead', 'site_manager', 'admin'].map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </Field>
          </div>
          <p className="muted small">Podrobná oprávnění rolí nastaví majitel ve firemní administraci (Etapa 2).</p>
          <label className="check"><input type="checkbox" checked={f.marketingConsent} onChange={(e) => set('marketingConsent', e.target.checked)} /> Firma souhlasí se zasíláním obchodních sdělení</label>
        </div>
      )}

      {step === 3 && created && (
        <div className="panel">
          <Alert kind="ok">Pronájem <strong>{f.companyName}</strong> byl vytvořen.</Alert>
          <div className="kv" style={{ marginBottom: 20 }}>
            <div>ID tenanta</div><div className="mono">{created.tenantId}</div>
            <div>ID licence</div><div className="mono">{created.license.licenseId}</div>
            <div>Aktivační odkaz</div><div className="small" style={{ wordBreak: 'break-all' }}>{created.license.activationUrl}</div>
          </div>
          <Field label="Jednorázový aktivační klíč" hint="Klíč se zobrazuje pouze nyní – v databázi je uložen jen jeho hash.">
            <div className="keybox">{created.license.key}</div>
          </Field>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn secondary" onClick={() => void copy(created.license.key)}>Kopírovat klíč</button>
            <button className="btn secondary" onClick={() => void copy(created.license.activationUrl)}>Kopírovat odkaz</button>
          </div>
        </div>
      )}

      {step === 4 && created && (
        <div className="panel">
          {!qr ? <p className="muted">Generuji…</p> : (
            <div className="grid cols-2">
              <div>
                <h3>Aktivace (soukromé)</h3>
                <img src={qr.activationQr} alt="QR kód aktivačního odkazu" width={200} height={200} />
                <p className="small muted">Obsahuje aktivační klíč – předat pouze majiteli.</p>
              </div>
              <div>
                <h3>Zaměstnanecká aplikace (veřejné)</h3>
                <img src={qr.employeeAppQr} alt="QR kód zaměstnanecké aplikace" width={200} height={200} />
                <p className="small muted">{qr.employeeAppUrl}</p>
              </div>
            </div>
          )}
          <div className="kv" style={{ margin: '16px 0' }}>
            <div>Firemní web</div><div>{qr?.companyUrl}</div>
            <div>Zaměstnanecká aplikace</div><div>{qr?.employeeAppUrl}</div>
          </div>
          <button className="btn" onClick={() => download('POST', `/admin/tenants/${created.tenantId}/install-package/pdf`, `instalace-${created.tenantId}.pdf`, { key: created.license.key }).catch((e) => setErr(errorText(e)))}>
            Stáhnout PDF instalační návod
          </button>
        </div>
      )}

      {step === 5 && created && (
        <div className="panel">
          <p>Zákazníkovi na <strong>{f.email}</strong> odešleme uvítací e-mail a aktivační instrukce s klíčem, odkazem a odkazem na zaměstnaneckou aplikaci.</p>
          {sent ? (
            <>
              <Alert kind={sent.activation_instructions === 'failed' ? 'error' : 'ok'}>
                Uvítací e-mail: {sent.tenant_created === 'logged' ? 'zaznamenán (vývojový režim bez SMTP)' : sent.tenant_created} · Aktivační instrukce: {sent.activation_instructions === 'logged' ? 'zaznamenány (vývojový režim bez SMTP)' : sent.activation_instructions}
              </Alert>
              <Link className="btn" to={`/admin/pronajmy/${created.tenantId}`}>Otevřít detail pronájmu</Link>
            </>
          ) : (
            <button className="btn" disabled={busy} onClick={() => void send()}>Odeslat e-mail s instrukcemi</button>
          )}
        </div>
      )}

      <div className="form-actions">
        {step > 0 && step < 3 && <button className="btn secondary" onClick={() => setStep(step - 1)}>Zpět</button>}
        {step < 2 && <button className="btn" onClick={next}>Pokračovat</button>}
        {step === 2 && <button className="btn" disabled={busy} onClick={() => void create()}>{busy ? 'Vytvářím…' : 'Vytvořit pronájem a licenci'}</button>}
        {step >= 3 && step < 5 && <button className="btn" onClick={() => setStep(step + 1)}>Pokračovat</button>}
      </div>
    </>
  );
}
