export const STATUS_LABEL: Record<string, string> = {
  pending_activation: 'Čeká na aktivaci',
  active: 'Aktivní',
  suspended: 'Pozastaveno',
  expired: 'Expirováno',
  terminated: 'Ukončeno',
  issued: 'Vystavena',
  activated: 'Aktivována',
  revoked: 'Zneplatněna',
  paid: 'Uhrazeno',
  unpaid: 'Neuhrazeno',
  cancelled: 'Zrušeno',
  sent: 'Odesláno',
  logged: 'Zaznamenáno (vývoj)',
  failed: 'Selhalo',
  skipped: 'Přeskočeno',
  pending: 'Odesílá se',
};

export const HISTORY_LABEL: Record<string, string> = {
  created: 'Vytvoření předplatného',
  plan_changed: 'Změna tarifu',
  price_changed: 'Změna ceny',
  extended: 'Prodloužení',
  shortened: 'Zkrácení',
  suspended: 'Pozastavení',
  restored: 'Obnovení',
  expired: 'Expirace',
  activated: 'Aktivace',
  payment_received: 'Přijatá platba',
  payment_unpaid: 'Neuhrazená platba',
  terminated: 'Ukončení pronájmu',
  manual: 'Ruční administrátorský zásah',
};

export const MODULE_LABEL: Record<string, string> = {
  attendance: 'Docházka',
  materials: 'Materiál',
  finance: 'Finance',
  invoices: 'Faktury',
  planning: 'Plánování',
  gps: 'GPS',
  photos: 'Fotodokumentace',
  voice: 'Hlasový asistent',
  advanced_stats: 'Pokročilé statistiky',
  partner_offers: 'Partnerské nabídky',
  advanced_reports: 'Pokročilé reporty',
};

export const ROLE_LABEL: Record<string, string> = {
  owner: 'Majitel',
  admin: 'Administrátor',
  site_manager: 'Stavbyvedoucí',
  lead: 'Vedoucí pracovník',
  employee: 'Zaměstnanec',
};

export function date(d?: string | Date | null) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric' });
}
export function dateTime(d?: string | Date | null) {
  if (!d) return '—';
  return new Date(d).toLocaleString('cs-CZ', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export function money(n?: number | null) {
  if (n == null) return '—';
  return new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 0 }).format(n);
}
export function daysUntil(d?: string | Date | null) {
  if (!d) return null;
  return Math.ceil((new Date(d).getTime() - Date.now()) / 86400_000);
}
export function toInputDate(d?: string | Date | null) {
  if (!d) return '';
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
