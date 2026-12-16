import { useEffect, useRef, useState } from 'react';
import { api, errorText, upload } from '../lib/api';
import { Alert, Field } from './ui';

/* Rozpoznávání řeči v prohlížeči (Chrome, Edge, Safari, Android). */
interface SR { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null }
const SpeechRecognition = (window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => SR }).webkitSpeechRecognition;

interface Extracted { summary: string; hours: number | null; materials: { name: string; qty: number; unit: string }[]; issues: string | null }
interface ProcessResult { id: string; extracted: Extracted; processor: 'ai' | 'rules'; processorError: string | null; materials: { name: string; qty: number; unit: string; materialId: string | null }[] }

/**
 * Hlasový zápis: diktování (nebo psaní) → rozbor (AI / pravidla) → kontrola
 * a úprava zaměstnancem → potvrzení. Nic se neuloží bez potvrzení.
 */
export function VoiceNote({ projects, defaultProjectId, onDone }: { projects: { id: string; name: string }[]; defaultProjectId?: string; onDone: () => void }) {
  const [projectId, setProjectId] = useState(defaultProjectId ?? '');
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [result, setResult] = useState<ProcessResult | null>(null);
  const [form, setForm] = useState<{ text: string; hours: string; issues: string; materials: { name: string; qty: number; unit: string; materialId: string | null; use: boolean }[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rec = useRef<SR | null>(null);
  const media = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [audio, setAudio] = useState<Blob | null>(null);

  useEffect(() => () => { rec.current?.stop(); media.current?.stop(); }, []);

  const start = async () => {
    setErr(null);
    if (SpeechRecognition) {
      const r = new SpeechRecognition();
      r.lang = 'cs-CZ';
      r.continuous = true;
      r.interimResults = false;
      r.onresult = (e) => {
        let add = '';
        for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) add += e.results[i][0].transcript;
        if (add) setText((t) => (t ? `${t} ${add.trim()}` : add.trim()));
      };
      r.onerror = (e) => { if (e.error !== 'no-speech') setErr(e.error === 'not-allowed' ? 'Mikrofon není povolen' : `Rozpoznávání řeči: ${e.error}`); };
      r.onend = () => setListening(false);
      rec.current = r;
      r.start();
    }
    // Nahrávka jako podklad (uloží se k zápisu); běží i tam, kde rozpoznávání řeči chybí.
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const m = new MediaRecorder(stream);
      chunks.current = [];
      m.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
      m.onstop = () => { stream.getTracks().forEach((t) => t.stop()); setAudio(new Blob(chunks.current, { type: m.mimeType.split(';')[0] || 'audio/webm' })); };
      media.current = m;
      m.start();
    } catch {
      if (!SpeechRecognition) { setErr('Mikrofon není dostupný – napište zápis do pole níže.'); return; }
    }
    setListening(true);
  };
  const stop = () => {
    rec.current?.stop();
    if (media.current?.state === 'recording') media.current.stop();
    setListening(false);
  };

  const process = async () => {
    setBusy(true);
    setErr(null);
    try {
      let id = entryId;
      if (!id) {
        const v = await api.post<{ id: string }>('/company/voice', { projectId: projectId || null, transcript: text, clientId: `voice-${crypto.randomUUID()}` });
        id = v.id;
        setEntryId(id);
        if (audio) await upload(`/company/voice/${id}/audio`, audio, 'zapis.webm').catch(() => undefined);
      }
      const r = await api.post<ProcessResult>(`/company/voice/${id}/process`, { transcript: text });
      setResult(r);
      setForm({ text: r.extracted.summary, hours: r.extracted.hours?.toString() ?? '', issues: r.extracted.issues ?? '', materials: r.materials.map((m) => ({ ...m, use: !!m.materialId })) });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!form || !entryId) return;
    setBusy(true);
    try {
      await api.post(`/company/voice/${entryId}/confirm`, { projectId, text: form.text, hours: form.hours ? Number(form.hours) : null, issues: form.issues || null, materials: form.materials.filter((m) => m.use && m.materialId).map((m) => ({ materialId: m.materialId, qty: m.qty })) });
      onDone();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="voice">
      {!defaultProjectId && (
        <Field label="Stavba"><select value={projectId} onChange={(e) => setProjectId(e.target.value)}><option value="">— vyberte —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      )}
      {!result && (
        <>
          <div className="voice-rec">
            <button type="button" className={`rec-btn ${listening ? 'on' : ''}`} onClick={listening ? stop : start} aria-pressed={listening}>
              <span className="rec-dot" />{listening ? 'Zastavit' : 'Diktovat'}
            </button>
            <span className="small muted">{listening ? 'Mluvte… např. „Dnes jsme zdili příčky, 8 hodin, spotřeba 40 kusů cihel, chybí překlady.“' : SpeechRecognition ? 'Nadiktujte, co se dnes udělalo, kolik hodin a jaký materiál.' : 'Tento prohlížeč neumí přepis řeči – zápis napište.'}</span>
          </div>
          <Field label="Text zápisu"><textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Co se dnes udělalo, hodiny, spotřebovaný materiál, problémy…" /></Field>
          {audio && <audio controls src={URL.createObjectURL(audio)} className="voice-audio" />}
          {err && <Alert kind="error">{err}</Alert>}
          <div className="form-actions"><button className="btn" disabled={busy || listening || text.trim().length < 3 || !projectId} onClick={process}>{busy ? 'Zpracovávám…' : 'Zpracovat'}</button></div>
        </>
      )}
      {result && form && (
        <>
          <Alert kind={result.processorError ? 'warn' : 'info'}>{result.processorError ?? (result.processor === 'ai' ? 'Návrh připravil AI asistent. Zkontrolujte ho před uložením.' : 'Návrh z automatického rozboru textu. Zkontrolujte ho před uložením.')}</Alert>
          <Field label="Popis práce"><textarea rows={4} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></Field>
          <div className="form-row"><Field label="Hodiny"><input type="number" min={0} max={24} step="0.25" value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} /></Field></div>
          <Field label="Problémy a potřeby"><textarea rows={2} value={form.issues} onChange={(e) => setForm({ ...form, issues: e.target.value })} /></Field>
          {form.materials.length > 0 && (
            <>
              <h3 className="form-sub">Spotřeba materiálu</h3>
              {form.materials.map((m, i) => (
                <div key={i} className="voice-mat">
                  <label className="check"><input type="checkbox" checked={m.use} disabled={!m.materialId} onChange={(e) => setForm({ ...form, materials: form.materials.map((x, j) => (j === i ? { ...x, use: e.target.checked } : x)) })} />{m.name}</label>
                  <input type="number" min={0} step="any" value={m.qty} onChange={(e) => setForm({ ...form, materials: form.materials.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) } : x)) })} aria-label="Množství" />
                  <span>{m.unit}</span>
                  {!m.materialId && <span className="small muted">není v katalogu – nezapíše se</span>}
                </div>
              ))}
            </>
          )}
          {err && <Alert kind="error">{err}</Alert>}
          <div className="form-actions">
            <button className="btn" disabled={busy || form.text.trim().length < 2} onClick={confirm}>Potvrdit a uložit</button>
            <button className="btn ghost" onClick={() => { setResult(null); setForm(null); }}>Upravit text</button>
          </div>
        </>
      )}
    </div>
  );
}
