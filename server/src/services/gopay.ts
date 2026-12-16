import { config } from '../config.js';
import type { PaymentProvider, WebhookResult } from './payments.js';

/**
 * Adaptér platební brány GoPay (REST API, https://doc.gopay.com/).
 * Přístupy: GOPAY_GOID, GOPAY_CLIENT_ID, GOPAY_CLIENT_SECRET; GOPAY_SANDBOX=false = ostrý provoz.
 * Notifikace GoPay nese jen ID platby (GET ?id=…), stav se proto vždy ověří dotazem na GoPay –
 * podvržená notifikace nic nezmění.
 */
const env = () => ({
  goid: process.env.GOPAY_GOID ?? '',
  clientId: process.env.GOPAY_CLIENT_ID ?? '',
  clientSecret: process.env.GOPAY_CLIENT_SECRET ?? '',
  base: process.env.GOPAY_SANDBOX === 'false' ? 'https://gate.gopay.cz/api' : 'https://gw.sandbox.gopay.com/api',
});

let token: { value: string; until: number; key: string } | null = null;
export function resetGopayToken() {
  token = null;
}

async function accessToken() {
  const e = env();
  const key = `${e.base}|${e.clientId}`;
  if (token && token.key === key && token.until > Date.now()) return token.value;
  const r = await fetch(`${e.base}/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${e.clientId}:${e.clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: 'grant_type=client_credentials&scope=payment-all',
  });
  if (!r.ok) throw new Error(`GoPay: přihlášení selhalo (${r.status})`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  // Token platí 30 minut; obnovíme ho o minutu dřív.
  token = { value: j.access_token, until: Date.now() + Math.max(60, (j.expires_in ?? 1800) - 60) * 1000, key };
  return token.value;
}

async function gopay<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${env().base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Object.assign(new Error(`GoPay: požadavek selhal (${r.status})`), { status: r.status });
  return (await r.json()) as T;
}

interface GoPayPayment { id: number; order_number: string; state: string; amount: number; currency: string; target?: { goid?: number | string }; gw_url?: string }

export function apiBaseUrl() {
  return (process.env.PUBLIC_API_URL || config.appUrl).replace(/\/$/, '');
}

async function status(id: string): Promise<WebhookResult | null> {
  if (!/^\d{1,20}$/.test(id)) return null;
  let p: GoPayPayment;
  try {
    p = await gopay<GoPayPayment>('GET', `/payments/payment/${id}`);
  } catch (e) {
    // Neznámá platba = neplatná notifikace; jiná chyba (výpadek brány) → 502, GoPay notifikaci zopakuje.
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
  // Platba musí patřit našemu obchodnímu účtu.
  if (String(p.target?.goid ?? '') !== env().goid) return null;
  const state = p.state === 'PAID' ? 'paid' : ['CANCELED', 'TIMEOUTED'].includes(p.state) ? 'failed' : 'pending';
  return { paymentId: p.order_number, status: state, providerRef: String(p.id), amountCents: p.amount };
}

export const gopayProvider: PaymentProvider = {
  id: 'gopay',
  label: 'GoPay (karta, bankovní tlačítka)',
  isConfigured: () => {
    const e = env();
    return /^\d{10}$/.test(e.goid) && !!e.clientId && !!e.clientSecret;
  },
  async checkout(p, tenant) {
    const id = p._id.toHexString();
    const r = await gopay<GoPayPayment>('POST', '/payments/payment', {
      payer: { contact: { email: tenant.email } },
      target: { type: 'ACCOUNT', goid: Number(env().goid) },
      amount: Math.round(p.amount * 100),
      currency: 'CZK',
      order_number: id,
      order_description: `Předplatné Řemeslníci – ${tenant.companyName}`.slice(0, 256),
      items: [{ type: 'ITEM', name: 'Předplatné platformy Řemeslníci', amount: Math.round(p.amount * 100), count: 1 }],
      callback: {
        return_url: `${config.appUrl}/firma/predplatne?platba=${id}`,
        notification_url: `${apiBaseUrl()}/api/v1/payments/webhook/gopay`,
      },
      lang: 'CS',
    });
    if (!r.gw_url) throw new Error('GoPay nevrátil adresu platební brány');
    return { kind: 'redirect', provider: 'gopay', url: r.gw_url, providerRef: String(r.id) };
  },
  async parseWebhook(_raw, _headers, query) {
    return status(String(query.id ?? ''));
  },
  checkStatus: status,
};
