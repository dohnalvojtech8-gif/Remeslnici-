import { useState } from 'react';
import { Alert, Badge, Empty, Field, Loading, Modal, Section, useToast } from '../../components/ui';
import { VoiceNote } from '../../components/VoiceNote';
import { api, errorText } from '../../lib/api';
import { useCompany } from '../../lib/company';
import { date, money } from '../../lib/format';
import type { ProjectDetail } from '../../lib/projects';
import { useApi } from '../../lib/useApi';
import { MovementModal, MovementTable, type Movement } from './Materials';

interface Log { id: string; userId: string; userName: string | null; date: string; hours: number | null; text: string; issues: string | null; source: string; status: string; photos: number }

export function WorklogsTab({ p }: { p: ProjectDetail }) {
  const { can, hasModule } = useCompany();
  const toast = useToast();
  const { data, error, reload } = useApi<{ items: Log[]; canApprove: boolean }>(`/company/worklogs?projectId=${p.id}`);
  const [mode, setMode] = useState<'manual' | 'voice' | null>(null);
  const approve = async (l: Log) => {
    try {
      await api.post(`/company/worklogs/${l.id}/approve`, {});
      void reload();
    } catch (e) {
      toast(errorText(e), 'error');
    }
  };
  return (
    <Section title="Pracovní zápisy" aside={can('worklogs:create') && <>{hasModule('voice') && <button className="btn secondary small" onClick={() => setMode('voice')}>Hlasový zápis</button>} <button className="btn small" onClick={() => setMode('manual')}>Nový zápis</button></>}>
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : !data.items.length ? <Empty>Zatím žádné zápisy ze stavby.</Empty> : (
        <ol className="timeline">
          {data.items.map((l) => (
            <li key={l.id}>
              <div className="small muted">{date(l.date)} · {l.userName}{l.hours != null ? ` · ${l.hours} h` : ''}{l.source === 'voice' ? ' · hlasem' : ''}</div>
              <div className="prewrap">{l.text}</div>
              {l.issues && <div className="issue">⚠ {l.issues}</div>}
              <div className="small">{l.status === 'approved' ? <Badge status="ok" label="Schváleno" /> : data.canApprove ? <button className="btn ghost small" onClick={() => approve(l)}>Schválit</button> : <Badge status="pending_activation" label="Odesláno" />}</div>
            </li>
          ))}
        </ol>
      )}
      {mode === 'manual' && <LogModal projectId={p.id} onClose={() => setMode(null)} onSaved={() => { setMode(null); toast('Zápis uložen'); void reload(); }} />}
      {mode === 'voice' && (
        <Modal title="Hlasový zápis" onClose={() => setMode(null)}>
          <VoiceNote projects={[{ id: p.id, name: p.name }]} defaultProjectId={p.id} onDone={() => { setMode(null); toast('Zápis uložen'); void reload(); }} />
        </Modal>
      )}
    </Section>
  );
}

function LogModal({ projectId, onClose, onSaved }: { projectId: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ date: new Date().toISOString().slice(0, 10), hours: '', text: '', issues: '' });
  const [err, setErr] = useState<string | null>(null);
  const [clientId] = useState(() => `wl-${crypto.randomUUID()}`);
  const save = async () => {
    try {
      await api.post('/company/worklogs', { projectId, date: f.date, hours: f.hours ? Number(f.hours) : null, text: f.text, issues: f.issues || null, clientId });
      onSaved();
    } catch (e) {
      setErr(errorText(e));
    }
  };
  return (
    <Modal title="Nový pracovní zápis" onClose={onClose}>
      <div className="form-row"><Field label="Datum"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field><Field label="Hodiny"><input type="number" min={0} max={24} step="0.25" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field></div>
      <Field label="Co se udělalo"><textarea rows={4} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} autoFocus /></Field>
      <Field label="Problémy a potřeby"><textarea rows={2} value={f.issues} onChange={(e) => setF({ ...f, issues: e.target.value })} /></Field>
      {err && <Alert kind="error">{err}</Alert>}
      <div className="form-actions"><button className="btn" disabled={f.text.trim().length < 2} onClick={save}>Uložit</button><button className="btn ghost" onClick={onClose}>Zrušit</button></div>
    </Modal>
  );
}

interface Summary { items: { materialId: string; name: string; unit: string; delivered: number; consumed: number; returned: number; balance: number; required: number | null; cost: number }[]; notStarted: { name: string; unit: string; required: number }[]; totalCost: number }

export function MaterialsTab({ p }: { p: ProjectDetail }) {
  const { can } = useCompany();
  const toast = useToast();
  const sum = useApi<Summary>(can('materials:view') ? `/company/materials/project/${p.id}` : null);
  const moves = useApi<{ items: Movement[] }>(`/company/material-movements?projectId=${p.id}`);
  const [move, setMove] = useState<Partial<Movement> | null>(null);
  const reload = () => { void sum.reload(); void moves.reload(); };
  return (
    <>
      {can('materials:view') && (
        <Section title="Bilance materiálu" aside={sum.data && can('finance:view') ? <span className="small">Náklady: <strong>{money(sum.data.totalCost)}</strong></span> : undefined}>
          {!sum.data ? <Loading /> : !sum.data.items.length && !sum.data.notStarted.length ? <Empty>Bez pohybů materiálu.</Empty> : (
            <table className="data">
              <thead><tr><th>Materiál</th><th className="num">Potřeba</th><th className="num">Dodáno</th><th className="num">Spotřebováno</th><th className="num">Vráceno</th><th className="num">Zůstatek</th>{can('finance:view') && <th className="num">Náklad</th>}</tr></thead>
              <tbody>
                {sum.data.items.map((m) => (
                  <tr key={m.materialId}>
                    <td><strong>{m.name}</strong></td>
                    <td className="num">{m.required != null ? `${m.required} ${m.unit}` : '—'}</td>
                    <td className="num">{m.delivered} {m.unit}</td>
                    <td className="num">{m.consumed} {m.unit}{m.required != null && m.consumed > m.required && <span className="danger-text"> ▲</span>}</td>
                    <td className="num">{m.returned} {m.unit}</td>
                    <td className={`num ${m.balance < 0 ? 'danger-text' : ''}`}>{m.balance} {m.unit}</td>
                    {can('finance:view') && <td className="num">{money(m.cost)}</td>}
                  </tr>
                ))}
                {sum.data.notStarted.map((m) => (
                  <tr key={m.name} className="muted"><td>{m.name}</td><td className="num">{m.required} {m.unit}</td><td className="num" colSpan={can('finance:view') ? 5 : 4}>zatím bez pohybu</td></tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}
      <Section title="Pohyby materiálu" aside={can('materials:create') && <button className="btn small" onClick={() => setMove({ type: 'consumption', projectId: p.id })}>Zapsat pohyb</button>}>
        {!moves.data ? <Loading /> : <MovementTable items={moves.data.items} onOpen={(m) => setMove(m)} />}
      </Section>
      {move && <MovementModal m={move} projects={[p]} fixedProject onClose={() => setMove(null)} onSaved={() => { setMove(null); toast('Uloženo'); reload(); }} />}
    </>
  );
}
