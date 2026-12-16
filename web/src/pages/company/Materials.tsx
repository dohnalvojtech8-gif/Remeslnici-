import { useState } from 'react';
import { Alert, Badge, DataTable, Field, Loading, Modal, PageHead, Tabs, useToast } from '../../components/ui';
import { api, download, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, dateTime, money } from '../../lib/format';
import { isoDay, type Project } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import { fmtVal } from './Attendance';

export interface Movement {
  id: string; materialId: string; materialName: string | null; unit: string | null; projectId: string | null; projectName: string | null; type: string; typeLabel: string; qty: number;
  unitPrice: number | null; total: number | null; date: string; note: string | null; userId: string; userName: string | null; source: string; voided: boolean; createdAt: string;
  corrections: { at: string; byName: string; reason: string; before: Record<string, unknown>; after: Record<string, unknown> }[];
}
interface MaterialItem { id: string; name: string; unit: string; sku: string | null; price: number | null; minStock: number | null; active: boolean; stock?: number; low?: boolean }
export const MOVEMENT_TYPES: Record<string, string> = { consumption: 'Spotřeba', delivery: 'Dodání na stavbu', purchase: 'Nákup', return: 'Vratka' };

export function Materials() {
  const { can } = useCompany();
  const toast = useToast();
  const [tab, setTab] = useState<'movements' | 'stock' | 'catalog'>('movements');
  const [projectId, setProjectId] = useState('');
  const [type, setType] = useState('');
  const projects = useApi<{ items: Project[] }>('/company/projects?status=all');
  const qs = new URLSearchParams({ ...(projectId ? { projectId } : {}), ...(type ? { type } : {}) });
  const moves = useApi<{ items: Movement[] }>(tab === 'movements' ? `/company/material-movements?${qs}` : null);
  const stock = useApi<{ items: MaterialItem[] }>(tab === 'stock' && can('materials:view') ? '/company/materials/stock' : null);
  const catalog = useApi<{ items: MaterialItem[] }>(tab === 'catalog' && can('materials:view') ? '/company/materials?all=true' : null);
  const [move, setMove] = useState<Partial<Movement> | null>(null);
  const [mat, setMat] = useState<Partial<MaterialItem> | null>(null);
  const from = isoDay(new Date(Date.now() - 31 * 86_400_000));
  return (
    <>
      <PageHead
        eyebrow="Provoz"
        title="Materiál"
        actions={<>
          {can('materials:export') && <button className="btn secondary" onClick={() => download('GET', `/company/material-movements/export?from=${from}&to=${isoDay(new Date())}${projectId ? `&projectId=${projectId}` : ''}`, 'material.csv').catch((e) => toast(errorText(e), 'error'))}>Export CSV (31 dní)</button>}
          {can('materials:update') && <button className="btn secondary" onClick={() => setMat({ unit: 'ks' })}>Nový materiál</button>}
          {can('materials:create') && <button className="btn" onClick={() => setMove({ type: 'consumption', projectId: projectId || null })}>Zapsat pohyb</button>}
        </>}
      />
      {can('materials:view') && <Tabs value={tab} onChange={setTab} items={[{ id: 'movements', label: 'Pohyby' }, { id: 'stock', label: 'Sklad' }, { id: 'catalog', label: 'Katalog' }]} />}
      {tab === 'movements' && (
        <>
          <div className="form-row">
            <Field label="Stavba"><select value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">Všechny</option>{projects.data?.items.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="Typ"><select value={type} onChange={(e) => setType(e.target.value)}><option value="">Vše</option>{Object.entries(MOVEMENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          </div>
          {moves.error && <Alert kind="error">{moves.error}</Alert>}
          {!moves.data ? <Loading /> : <MovementTable items={moves.data.items} onOpen={(m) => setMove(m)} />}
        </>
      )}
      {tab === 'stock' && (!stock.data ? <Loading /> : (
        <DataTable rows={stock.data.items} rowKey={(r) => r.id} empty="Katalog materiálu je prázdný"
          columns={[
            { head: 'Materiál', cell: (r) => <strong>{r.name}</strong> },
            { head: 'Na skladě', num: true, cell: (r) => <span className={r.low ? 'danger-text' : ''}>{r.stock} {r.unit}</span> },
            { head: 'Minimum', num: true, cell: (r) => (r.minStock != null ? `${r.minStock} ${r.unit}` : '—') },
            { head: 'Stav', cell: (r) => (r.low ? <Badge status="failed" label="Pod minimem" /> : <Badge status="ok" label="V pořádku" />) },
          ]}
          mobile={(r) => ({ title: r.name, meta: [<><span>Na skladě</span><strong>{r.stock} {r.unit}</strong></>] })} />
      ))}
      {tab === 'catalog' && (!catalog.data ? <Loading /> : (
        <DataTable rows={catalog.data.items} rowKey={(r) => r.id} empty="Zatím žádný materiál" onRowClick={can('materials:update') ? (r) => setMat(r) : undefined}
          columns={[
            { head: 'Název', cell: (r) => <strong>{r.name}</strong> },
            { head: 'Kód', cell: (r) => r.sku ?? '' },
            { head: 'Jednotka', cell: (r) => r.unit },
            { head: 'Cena / j.', num: true, cell: (r) => money(r.price) },
            { head: 'Minimum', num: true, cell: (r) => r.minStock ?? '' },
            { head: 'Stav', cell: (r) => <Badge status={r.active ? 'ok' : 'skipped'} label={r.active ? 'Aktivní' : 'Vyřazený'} /> },
          ]}
          mobile={(r) => ({ title: r.name, meta: [<><span>{r.unit}</span><span>{money(r.price)}</span></>] })} />
      ))}
      {move && <MovementModal m={move} projects={projects.data?.items ?? []} onClose={() => setMove(null)} onSaved={() => { setMove(null); toast('Uloženo'); void moves.reload(); }} />}
      {mat && <MaterialModal m={mat} onClose={() => setMat(null)} onSaved={() => { setMat(null); toast('Uloženo'); void catalog.reload(); void stock.reload(); }} />}
    </>
  );
}

export function MovementTable({ items, onOpen }: { items: Movement[]; onOpen: (m: Movement) => void }) {
  return (
    <DataTable rows={items} rowKey={(r) => r.id} onRowClick={onOpen} empty="Žádné pohyby materiálu"
      columns={[
        { head: 'Datum', cell: (r) => date(r.date) },
        { head: 'Materiál', cell: (r) => <span className={r.voided ? 'voided' : ''}>{r.materialName}</span> },
        { head: 'Typ', cell: (r) => <span className={`mv mv-${r.type}`}>{r.typeLabel}</span> },
        { head: 'Množství', num: true, cell: (r) => <span className={r.voided ? 'voided' : ''}>{r.qty} {r.unit}</span> },
        { head: 'Stavba', cell: (r) => r.projectName ?? <span className="muted">Sklad</span> },
        { head: 'Zapsal', cell: (r) => <>{r.userName}{r.source === 'voice' && <span className="pill small">hlasem</span>}</> },
        { head: '', cell: (r) => <>{r.voided && <Badge status="skipped" label="Storno" />}{r.corrections.length > 0 && !r.voided && <span className="pill small">opraveno</span>}</> },
      ]}
      mobile={(r) => ({ title: <span className={r.voided ? 'voided' : ''}>{r.materialName} · {r.qty} {r.unit}</span>, meta: [<><span>{r.typeLabel}</span><span>{date(r.date)}</span></>, <><span>{r.projectName ?? 'Sklad'}</span><span>{r.userName}</span></>] })} />
  );
}

export function MovementModal({ m, projects, fixedProject, onClose, onSaved }: { m: Partial<Movement>; projects: Project[]; fixedProject?: boolean; onClose: () => void; onSaved: () => void }) {
  const { can, me } = useCompany();
  const opts = useApi<{ items: { id: string; name: string; unit: string }[] }>('/company/materials/options');
  const isNew = !m.id;
  const [clientId] = useState(() => `mat-${crypto.randomUUID()}`);
  const [f, setF] = useState({ materialId: m.materialId ?? '', projectId: m.projectId ?? '', type: m.type ?? 'consumption', qty: m.qty?.toString() ?? '', unitPrice: m.unitPrice?.toString() ?? '', date: (m.date ?? new Date().toISOString()).slice(0, 10), note: m.note ?? '', reason: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sameDay = m.id && new Date().toISOString().slice(0, 10) === m.createdAt?.slice(0, 10);
  const canFix = !m.voided && (can('materials:update') || (m.userId === me?.user.id && sameDay));
  const unit = opts.data?.items.find((x) => x.id === f.materialId)?.unit ?? m.unit ?? '';
  const save = async () => {
    setBusy(true);
    try {
      if (isNew) await api.post('/company/material-movements', { materialId: f.materialId, projectId: f.projectId || null, type: f.type, qty: Number(f.qty), unitPrice: f.unitPrice ? Number(f.unitPrice) : null, date: f.date, note: f.note || null, clientId });
      else await api.patch(`/company/material-movements/${m.id}`, { qty: Number(f.qty), unitPrice: f.unitPrice ? Number(f.unitPrice) : null, date: f.date, note: f.note || null, type: f.type, reason: f.reason });
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const voidIt = async () => {
    const reason = window.prompt('Důvod storna:');
    if (!reason || reason.trim().length < 3) return;
    try {
      await api.post(`/company/material-movements/${m.id}/void`, { reason });
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const disabled = !isNew && !canFix;
  return (
    <Modal title={isNew ? 'Zapsat pohyb materiálu' : `${m.typeLabel} – ${m.materialName}`} onClose={onClose}>
      <fieldset disabled={disabled} className="plain">
        <Field label="Materiál">
          <select value={f.materialId} disabled={!isNew} onChange={(e) => setF({ ...f, materialId: e.target.value })}>
            <option value="">— vyberte —</option>
            {opts.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.unit})</option>)}
            {!isNew && <option value={m.materialId}>{m.materialName}</option>}
          </select>
        </Field>
        <div className="seg" role="radiogroup" aria-label="Typ pohybu">
          {Object.entries(MOVEMENT_TYPES).map(([k, v]) => <button type="button" key={k} role="radio" aria-checked={f.type === k} className={f.type === k ? 'on' : ''} onClick={() => setF({ ...f, type: k })}>{v}</button>)}
        </div>
        {!fixedProject && (
          <Field label="Stavba"><select value={f.projectId} disabled={!isNew} onChange={(e) => setF({ ...f, projectId: e.target.value })}>{can('materials:update') && <option value="">Sklad (bez stavby)</option>}{!can('materials:update') && <option value="">— vyberte —</option>}{projects.filter((p) => p.status !== 'cancelled').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        )}
        <div className="form-row">
          <Field label={`Množství${unit ? ` (${unit})` : ''}`}><input type="number" inputMode="decimal" min={0} step="any" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} /></Field>
          {f.type === 'purchase' && <Field label="Cena za jednotku (Kč)"><input type="number" min={0} step="any" value={f.unitPrice} onChange={(e) => setF({ ...f, unitPrice: e.target.value })} /></Field>}
          <Field label="Datum"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        </div>
        <Field label="Poznámka"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {!isNew && canFix && <Field label="Důvod opravy" hint="Ukládá se do historie"><input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>}
      </fieldset>
      {m.corrections && m.corrections.length > 0 && (
        <ol className="timeline">{m.corrections.map((c, i) => <li key={i}><div className="small muted">{dateTime(c.at)} · {c.byName}</div><strong>{c.reason}</strong><div className="small">{Object.keys(c.after).map((k) => `${k}: ${fmtVal(c.before[k])} → ${fmtVal(c.after[k])}`).join(' · ')}</div></li>)}</ol>
      )}
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions">
        {isNew && <button className="btn" disabled={busy || !f.materialId || !(Number(f.qty) > 0) || (!f.projectId && !can('materials:update'))} onClick={save}>Uložit</button>}
        {!isNew && canFix && <button className="btn" disabled={busy || f.reason.trim().length < 3} onClick={save}>Uložit opravu</button>}
        {!isNew && canFix && <button className="btn ghost" onClick={voidIt}>Stornovat</button>}
        <button className="btn ghost" onClick={onClose}>Zavřít</button>
      </div>
    </Modal>
  );
}

function MaterialModal({ m, onClose, onSaved }: { m: Partial<MaterialItem>; onClose: () => void; onSaved: () => void }) {
  const { can } = useCompany();
  const [f, setF] = useState({ name: m.name ?? '', unit: m.unit ?? 'ks', sku: m.sku ?? '', price: m.price?.toString() ?? '', minStock: m.minStock?.toString() ?? '', active: m.active ?? true });
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    try {
      const body = { name: f.name, unit: f.unit, sku: f.sku || null, price: f.price ? Number(f.price) : null, minStock: f.minStock ? Number(f.minStock) : null, active: f.active };
      if (m.id) await api.patch(`/company/materials/${m.id}`, body);
      else await api.post('/company/materials', body);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  const remove = async () => {
    if (!window.confirm('Odebrat materiál? Pokud má pohyby, jen se vyřadí z nabídky.')) return;
    try {
      await api.del(`/company/materials/${m.id}`);
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title={m.id ? 'Upravit materiál' : 'Nový materiál'} onClose={onClose}>
      <div className="form-row"><Field label="Název"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field><Field label="Jednotka"><input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} list="units" /></Field></div>
      <datalist id="units">{['ks', 'm', 'm2', 'm3', 'kg', 't', 'l', 'pytel', 'bal', 'paleta'].map((u) => <option key={u} value={u} />)}</datalist>
      <div className="form-row"><Field label="Kód / SKU"><input value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field><Field label="Cena za jednotku (Kč)"><input type="number" min={0} step="any" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field><Field label="Minimální zásoba"><input type="number" min={0} value={f.minStock} onChange={(e) => setF({ ...f, minStock: e.target.value })} /></Field></div>
      {m.id && <label className="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Aktivní (nabízí se při zápisu)</label>}
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions"><button className="btn" disabled={!f.name.trim() || !f.unit.trim()} onClick={save}>Uložit</button>{m.id && can('materials:delete') && <button className="btn ghost" onClick={remove}>Odebrat</button>}<button className="btn ghost" onClick={onClose}>Zrušit</button></div>
    </Modal>
  );
}
