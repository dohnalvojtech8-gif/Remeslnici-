import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';

/**
 * Realtime události (live podpora, upozornění) přes Server-Sent Events.
 * Běží v rámci procesu; při více instancích je nutné přidat sdílenou sběrnici
 * (např. PostgreSQL LISTEN/NOTIFY nebo Redis pub/sub) – viz docs/provoz.md.
 */
export interface RtEvent { channel: 'support' | 'notifications'; tenantId: string | null; userId?: string | null; ticketId?: string; kind: string; data?: unknown }
const bus = new EventEmitter();
bus.setMaxListeners(0);

export function publish(e: RtEvent) {
  bus.emit('event', e);
}

/** Otevře SSE stream; `filter` rozhoduje, které události tento klient smí dostat. */
export function openStream(req: Request, res: Response, filter: (e: RtEvent) => boolean) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write('retry: 5000\n\n');
  const send = (e: RtEvent) => {
    if (!filter(e)) return;
    res.write(`event: ${e.channel}\ndata: ${JSON.stringify({ kind: e.kind, ticketId: e.ticketId ?? null, data: e.data ?? null })}\n\n`);
  };
  bus.on('event', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('event', send);
  });
}

export const listenerCount = () => bus.listenerCount('event');
