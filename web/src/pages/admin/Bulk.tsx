import { useState } from 'react';
import { Alert, Badge, DataTable, Field, PageHead, Section, Tabs, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { dateTime, STATUS_LABEL } from '../../lib/format';
import { useApi } from '../../lib/useApi';
import type { Plan } from './TenantWizard';

type OpType = 'email' | 'extend' | 'suspend' | 'restore' | 'change_plan';
interface PreviewRow { tenantId: string; companyName: string; email: string; status: string; skipReason: string | null }
interface Preview { rows: PreviewRow[]; affectedCount: number; confirmationToken: string | null; sample: { subject: string; html: string } | null }

const OPS: { id: OpType; label: string }[] = [
  { id: 'email', label: 'Hromadný e-mail / upomínky' },
  { id: 'extend', label: 'Prodloužení' },
  { id: 'change_plan', label: 'Změna tarifu' },
  { id: 'suspend', label: 'Pozastavení' },
  { id: 'restore', label: 'Obnovení' },
];

export function Bulk() {
  const toast = useToast();
  const plans = useApi<{ items: Plan[] }>('/admin/plans');
  const jobs = useApi<{ items: { _id: string; type: string; createdAt: string; createdBy: string; tenantIds: string[]; results: { ok: boolean; skipped?: boolean }[] }[] }>('/admin/bulk/jobs');
  const [op, setOp] = useState<OpType>('email');
  const [sel, setSel] = useState({ statuses: ['active'] as string[], planCode: '', expiringDays: '' });
  const [p, setP] = useState({ templateKey: 'bulk_message', subject: '', message: '', months: 12, reason: '', planCode: '', applyPlanPrices: true, notify: true });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<{ ok: number; failed: number; skipped: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const params = () => {
    switch (op) {
      case 'email': return { type: 'email', templateKey: p.templateKey, ...(p.templateKey === 'bulk_message' ? { subject: p.subject, message: p.message } : {}) };
      case 'extend': return { type: 'extend', months: p.months, notify: p.notify };
      case 'suspend': return { type: 'suspend', reason: p.reason, notify: p.notify };
      case 'restore': return { type: 'restore', notify: p.notify };
      case 'change_plan': return { type: 'change_plan', planCode: p.planCode, applyPlanPrices: p.applyPlanPrices, notify: p.notify };
    }
  };

  const doPreview = async () => {
    setErr(null);
    setResult(null);
    setBusy(true);
    try {
      setPreview(await api.post<Preview>('/admin/bulk/preview', {
        selection: { statuses: sel.statuses.length ? sel.statuses : undefined, planCode: sel.planCode || undefined, expiringDays: sel.expiringDays ? Number(sel.expiringDays) : undefined },
        params: params(),
      }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    if (!preview?.confirmationToken) return;
    setBusy(true);
    try {
      const r = await api.post<{ results: { ok: boolean; skipped?: boolean }[] }>('/admin/bulk/execute', {
        params: params(),
        tenantIds: preview.rows.filter((r) => !r.skipReason).map((r) => r.tenantId),
        confirmationToken: preview.confirmationToken,
      });
      setResult({ ok: r.results.filter((x) => x.ok).length, failed: r.results.filter((x) => !x.ok && !x.skipped).length, skipped: r.results.filter((x) => x.skipped).length });
      setPreview(null);
      toast('Hromadná operace provedena');
      void jobs.reload();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = (s: string) => setSel({ ...sel, statuses: sel.statuses.includes(s) ? sel.statuses.filter((x) => x !== s) : [...sel.statuses, s] });

  return (
    <>
      <PageHead eyebrow="05 · Hromadná komunikace" title="Hromadné operace">
        <p className="muted" style={{ marginBottom: 0, maxWidth: 680 }}>Každá operace nejprve zobrazí seznam dotčených firem. Provedení vyžaduje potvrzení přesně tohoto seznamu a je zapsáno do auditu.</p>
      </PageHead>
      <Tabs value={op} onChange={(v) => { setOp(v); setPreview(null); setResult(null); }} items={OPS} />
      {err && <Alert kind="error">{err}</Alert>}
      {result && <Alert kind={result.failed ? 'warn' : 'ok'}>Provedeno: {result.ok} · přeskočeno: {result.skipped} · chyby: {result.failed}</Alert>}

      <div className="grid cols-2">
        <Section n="01" title="Výběr firem">
          <div className="form-row">
            {['active', 'pending_activation', 'suspended', 'expired'].map((s) => (
              <label key={s} className="check"><input type="checkbox" checked={sel.statuses.includes(s)} onChange={() => toggleStatus(s)} /> {STATUS_LABEL[s]}</label>
            ))}
          </div>
          <div className="form-row">
            <Field label="Tarif"><select value={sel.planCode} onChange={(e) => setSel({ ...sel, planCode: e.target.value })}><option value="">Libovolný</option>{plans.data?.items.map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select></Field>
            <Field label="Expirace do (dní)"><input type="number" min={0} placeholder="neomezeno" value={sel.expiringDays} onChange={(e) => setSel({ ...sel, expiringDays: e.target.value })} /></Field>
          </div>
        </Section>
        <Section n="02" title="Parametry">
          {op === 'email' && (
            <>
              <Field label="Šablona">
                <select value={p.templateKey} onChange={(e) => setP({ ...p, templateKey: e.target.value })}>
                  <option value="bulk_message">Vlastní zpráva (obchodní sdělení – jen firmy se souhlasem)</option>
                  <option value="expiration_reminder">Upomínka expirace</option>
                  <option value="payment_overdue">Upomínka neuhrazené platby (jen firmy s dluhem)</option>
                </select>
              </Field>
              {p.templateKey === 'bulk_message' && (
                <>
                  <Field label="Předmět"><input type="text" value={p.subject} onChange={(e) => setP({ ...p, subject: e.target.value })} /></Field>
                  <Field label="Text zprávy" hint="Lze použít **tučně** a [odkaz](https://…)"><textarea value={p.message} onChange={(e) => setP({ ...p, message: e.target.value })} /></Field>
                </>
              )}
            </>
          )}
          {op === 'extend' && <Field label="Prodloužit o (měsíců)"><input type="number" min={1} max={36} value={p.months} onChange={(e) => setP({ ...p, months: Number(e.target.value) })} /></Field>}
          {op === 'suspend' && <Field label="Důvod pozastavení"><input type="text" value={p.reason} onChange={(e) => setP({ ...p, reason: e.target.value })} /></Field>}
          {op === 'change_plan' && (
            <>
              <Field label="Nový tarif"><select value={p.planCode} onChange={(e) => setP({ ...p, planCode: e.target.value })}><option value="">Vyberte…</option>{plans.data?.items.filter((x) => x.active).map((x) => <option key={x.code} value={x.code}>{x.name}</option>)}</select></Field>
              <label className="check"><input type="checkbox" checked={p.applyPlanPrices} onChange={(e) => setP({ ...p, applyPlanPrices: e.target.checked })} /> Převzít ceny tarifu</label>
            </>
          )}
          {op !== 'email' && <label className="check"><input type="checkbox" checked={p.notify} onChange={(e) => setP({ ...p, notify: e.target.checked })} /> Informovat firmy e-mailem</label>}
          <button className="btn" disabled={busy} onClick={() => void doPreview()}>Zobrazit dotčené firmy</button>
        </Section>
      </div>

      {preview && (
        <Section n="03" title={`Potvrzení: ${preview.affectedCount} z ${preview.rows.length} firem`}>
          <DataTable
            rows={preview.rows}
            rowKey={(r) => r.tenantId}
            empty="Výběru neodpovídá žádná firma"
            columns={[
              { head: 'Firma', cell: (r) => <><strong>{r.companyName}</strong><div className="muted small">{r.email}</div></> },
              { head: 'Stav', cell: (r) => <Badge status={r.status} /> },
              { head: 'Provede se', cell: (r) => (r.skipReason ? <span className="muted">Přeskočí se: {r.skipReason}</span> : <Badge status="ok" label="Ano" />) },
            ]}
            mobile={(r) => ({ title: r.companyName, meta: [<span>{r.skipReason ? `Přeskočí se: ${r.skipReason}` : 'Provede se'}</span>] })}
          />
          {preview.sample && (
            <>
              <h3 style={{ margin: '24px 0 8px' }}>Ukázka e-mailu: {preview.sample.subject}</h3>
              <iframe title="Náhled e-mailu" className="email-preview" sandbox="" srcDoc={preview.sample.html} />
            </>
          )}
          <div className="form-actions">
            <button className="btn secondary" onClick={() => setPreview(null)}>Zrušit</button>
            <button className={`btn ${op === 'suspend' ? 'danger' : ''}`} disabled={busy || !preview.confirmationToken} onClick={() => void execute()}>Potvrdit a provést pro {preview.affectedCount} firem</button>
          </div>
        </Section>
      )}

      <Section n="04" title="Historie hromadných operací">
        <DataTable
          rows={jobs.data?.items ?? []}
          rowKey={(r) => r._id}
          empty="Zatím žádné hromadné operace"
          columns={[
            { head: 'Čas', cell: (r) => dateTime(r.createdAt) },
            { head: 'Operace', cell: (r) => OPS.find((o) => o.id === r.type)?.label ?? r.type },
            { head: 'Provedl', cell: (r) => r.createdBy },
            { head: 'Firem', num: true, cell: (r) => r.tenantIds.length },
            { head: 'Úspěch', num: true, cell: (r) => r.results.filter((x) => x.ok).length },
          ]}
          mobile={(r) => ({ title: OPS.find((o) => o.id === r.type)?.label ?? r.type, meta: [<><span>{dateTime(r.createdAt)}</span><span>{r.results.filter((x) => x.ok).length}/{r.tenantIds.length}</span></>] })}
        />
      </Section>
    </>
  );
}
