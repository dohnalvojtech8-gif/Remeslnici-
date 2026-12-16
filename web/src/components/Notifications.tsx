import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../lib/api';
import { dateTime } from '../lib/format';

interface Item { id: string; kind: string; title: string; message: string; link: string | null; readAt: string | null; createdAt: string }

/** Upozornění v horní liště (změny plánu, nové úkoly, žádosti…). Obnovuje se každou minutu. */
export function Notifications({ initialUnread }: { initialUnread: number }) {
  const [unread, setUnread] = useState(initialUnread);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[] | null>(null);
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const load = async () => {
    try {
      const r = await api.get<{ unread: number; items: Item[] }>('/company/notifications');
      setUnread(r.unread);
      setItems(r.items);
    } catch {
      /* ignorujeme – další pokus při příštím intervalu */
    }
  };
  useEffect(() => {
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const toggle = () => {
    setOpen(!open);
    if (!open) void load();
  };
  const readAll = async () => {
    await api.post('/company/notifications/read', {});
    void load();
  };
  const go = async (n: Item) => {
    if (!n.readAt) await api.post('/company/notifications/read', { ids: [n.id] }).catch(() => undefined);
    setOpen(false);
    void load();
    if (n.link) nav(n.link);
  };
  return (
    <div className="notif" ref={ref}>
      <button className="btn ghost small notif-btn" onClick={toggle} aria-label={`Upozornění (${unread} nepřečtených)`} aria-expanded={open}>
        Upozornění{unread > 0 && <span className="notif-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label="Upozornění">
          <div className="notif-head"><strong>Upozornění</strong>{unread > 0 && <button className="btn ghost small" onClick={readAll}>Označit vše jako přečtené</button>}</div>
          {!items ? <div className="muted small notif-empty">Načítám…</div> : !items.length ? <div className="muted small notif-empty">Žádná upozornění</div> : (
            <ul>
              {items.map((n) => (
                <li key={n.id} className={n.readAt ? '' : 'unread'}>
                  <button onClick={() => go(n)}>
                    <strong>{n.title}</strong>
                    <span>{n.message}</span>
                    <span className="small muted">{dateTime(n.createdAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
