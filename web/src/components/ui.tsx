import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { STATUS_LABEL } from '../lib/format';

export function PageHead({ eyebrow, title, actions, children }: { eyebrow?: string; title: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {children}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export function Section({ n, title, aside, children }: { n?: string; title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <div className="section-head">
        {n && <span className="n">{n}</span>}
        <h2>{title}</h2>
        {aside && <div className="aside">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

export function Badge({ status, label }: { status: string; label?: string }) {
  return <span className={`badge ${status}`}>{label ?? STATUS_LABEL[status] ?? status}</span>;
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="err">{error}</span>}
    </div>
  );
}

export function Alert({ kind = 'info', children }: { kind?: 'info' | 'error' | 'warn' | 'ok'; children: ReactNode }) {
  return <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : undefined}>{children}</div>;
}

export function Loading() {
  return <div className="muted small" aria-live="polite">Načítám…</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Modal({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true">
        <div className="modal-head" style={{ display: 'flex', alignItems: 'center' }}>
          <h2 style={{ flex: 1 }}>{title}</h2>
          <button className="btn ghost" onClick={onClose} aria-label="Zavřít">Zavřít</button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: string }[] }) {
  return (
    <div className="tabs" role="tablist">
      {items.map((i) => (
        <button key={i.id} role="tab" aria-selected={value === i.id} className={value === i.id ? 'active' : ''} onClick={() => onChange(i.id)}>
          {i.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Responzivní tabulka: na desktopu tabulka, na mobilu seznam karet
 * (tabulky se na malé obrazovky automaticky nepřevádějí).
 */
export function DataTable<T>({
  rows,
  columns,
  rowKey,
  onRowClick,
  mobile,
  empty = 'Žádné záznamy',
}: {
  rows: T[];
  columns: { head: string; cell: (r: T) => ReactNode; num?: boolean; className?: string }[];
  rowKey: (r: T) => string;
  onRowClick?: (r: T) => void;
  mobile: (r: T) => { title: ReactNode; meta?: ReactNode[] };
  empty?: string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <>
      <div className="table-wrap desktop-only">
        <table className="data">
          <thead>
            <tr>{columns.map((c) => <th key={c.head} className={c.num ? 'num' : ''}>{c.head}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className={onRowClick ? 'clickable' : ''} onClick={onRowClick ? () => onRowClick(r) : undefined}>
                {columns.map((c) => <td key={c.head} className={`${c.num ? 'num' : ''} ${c.className ?? ''}`}>{c.cell(r)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mobile-list">
        {rows.map((r) => {
          const m = mobile(r);
          return (
            <div key={rowKey(r)} className="item" role={onRowClick ? 'button' : undefined} tabIndex={onRowClick ? 0 : undefined} onClick={onRowClick ? () => onRowClick(r) : undefined}>
              <strong>{m.title}</strong>
              {m.meta?.map((x, i) => <div className="row" key={i}>{x}</div>)}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- toast

const ToastCtx = createContext<(msg: string, kind?: 'ok' | 'error') => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; kind: 'ok' | 'error' } | null>(null);
  const show = useCallback((msg: string, kind: 'ok' | 'error' = 'ok') => {
    setT({ msg, kind });
    setTimeout(() => setT(null), 4500);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {t && <div className={`toast ${t.kind}`} role="status">{t.msg}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);
