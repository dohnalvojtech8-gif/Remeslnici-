import { useEffect, useRef, useState } from 'react';

/**
 * Živé události přes Server-Sent Events (live podpora). EventSource se sám
 * znovu připojuje; `connected` slouží pro indikátor spojení v rozhraní.
 */
export function useLiveEvents(url: string | null, onEvent: (e: { kind: string; ticketId: string | null }) => void) {
  const cb = useRef(onEvent);
  cb.current = onEvent;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!url || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/v1${url}`, { withCredentials: true });
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('support', (m) => {
      try {
        cb.current(JSON.parse((m as MessageEvent).data));
      } catch {
        /* poškozená zpráva – ignorovat */
      }
    });
    return () => {
      es.close();
      setConnected(false);
    };
  }, [url]);
  return connected;
}
