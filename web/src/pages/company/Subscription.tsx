import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Alert, Badge, DataTable, Loading, Modal, PageHead, Section, useToast } from '../../components/ui';
import { api, errorText } from '../../lib/api';
import { date, daysUntil, money } from '../../lib/format';
import { useApi } from '../../lib/useApi';

interface Pay { _id: string; amount: number; periodFrom: string | null; periodTo: string | null; dueDate: string; status: 'paid' | 'unpaid'; paidAt: string | null; kind: 'manual' | 'renewal'; variableSymbol: string | null }
interface Res {
  subscription: { planName: string; billingPeriod: 'monthly' | 'yearly'; expiresAt: string; autoRenew: boolean; price: number; discountPercent: number; renewalLeadDays: number } | null;
  provider: { id: string; label: string; configured: boolean };
  payments: Pay[];
}
type Checkout =
  | { kind: 'redirect'; url: string }
  | { kind: 'bank_transfer'; iban: string; accountName: string; amount: number; variableSymbol: string; message: string; spayd: string };

export function Subscription() {
  const { data, error, reload } = useApi<Res>('/company/subscription');
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const back = params.get('platba');
  // Návrat z platební brány: ověříme stav u brány (notifikace může dorazit později).
  useEffect(() => {
    if (!back) return;
    api.post<{ status: string }>(`/company/subscription/payments/${back}/refresh`)
      .then((r) => { toast(r.status === 'paid' ? 'Platba přijata, předplatné je prodloužené. Děkujeme.' : 'Platba zatím nebyla dokončena. Pokud jste platili, stav se během chvíle aktualizuje.', r.status === 'paid' ? undefined : 'error'); void reload(); })
      .catch(() => null)
      .finally(() => setParams({}, { replace: true }));
  }, [back]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pay, setPay] = useState<{ p: Pay; c: Checkout; qr: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const openPay = async (p: Pay) => {
    setBusy(p._id);
    try {
      const r = await api.post<{ checkout: Checkout; qr: string | null }>(`/company/subscription/payments/${p._id}/checkout`);
      if (r.checkout.kind === 'redirect') window.location.assign(r.checkout.url);
      else setPay({ p, c: r.checkout, qr: r.qr });
    } catch (e) {
      toast(errorText(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  const s = data?.subscription;
  const left = s ? daysUntil(s.expiresAt) : null;
  return (
    <>
      <PageHead eyebrow="Nastavení" title="Předplatné a platby" />
      {error && <Alert kind="error">{error}</Alert>}
      {!data ? <Loading /> : (
        <>
          <Section n="01" title="Předplatné">
            {!s ? <Alert kind="warn">Předplatné nebylo nalezeno. Kontaktujte provozovatele.</Alert> : (
              <div className="sub-grid">
                <div><div className="eyebrow">Tarif</div><strong>{s.planName}</strong></div>
                <div><div className="eyebrow">Platnost do</div><strong className="num">{date(s.expiresAt)}</strong>{left != null && <div className="muted small">{left >= 0 ? `zbývá ${left} dní` : 'vypršelo'}</div>}</div>
                <div><div className="eyebrow">Cena</div><strong className="num">{money(s.price * (1 - s.discountPercent / 100))}</strong><div className="muted small">{s.billingPeriod === 'yearly' ? 'za rok' : 'za měsíc'}{s.discountPercent ? ` · sleva ${s.discountPercent} %` : ''} · bez DPH</div></div>
                <div><div className="eyebrow">Obnova</div><Badge status={s.autoRenew ? 'ok' : 'suspended'} label={s.autoRenew ? 'Automatická' : 'Ruční'} /><div className="muted small">{s.autoRenew ? `Platbu vystavíme ${s.renewalLeadDays} dní před koncem` : 'O prodloužení požádejte provozovatele'}</div></div>
              </div>
            )}
          </Section>
          <Section n="02" title="Platby">
            {data.payments.some((p) => p.status === 'unpaid') && !data.provider.configured && <Alert kind="warn">Online úhrada zatím není nastavena. Platební údaje vám pošle provozovatel.</Alert>}
            <DataTable
              rows={data.payments}
              rowKey={(p) => p._id}
              empty="Zatím žádné platby."
              columns={[
                { head: 'Období', cell: (p) => <span className="num">{p.periodFrom ? `${date(p.periodFrom)} – ${date(p.periodTo)}` : '—'}</span> },
                { head: 'Částka', num: true, cell: (p) => <strong>{money(p.amount)}</strong> },
                { head: 'Splatnost', cell: (p) => <span className="num">{date(p.dueDate)}</span> },
                { head: 'VS', cell: (p) => <span className="mono small">{p.variableSymbol ?? '—'}</span> },
                { head: 'Stav', cell: (p) => <Badge status={p.status === 'paid' ? 'ok' : 'warn'} label={p.status === 'paid' ? `Zaplaceno ${date(p.paidAt)}` : 'K úhradě'} /> },
                { head: '', cell: (p) => p.status === 'unpaid' && data.provider.configured ? <button className="btn small" disabled={!!busy} onClick={() => void openPay(p)}>{busy === p._id ? 'Načítám…' : 'Zaplatit'}</button> : null },
              ]}
              mobile={(p) => ({ title: money(p.amount), meta: [<><span>splatnost {date(p.dueDate)}{p.variableSymbol ? ` · VS ${p.variableSymbol}` : ''}</span><Badge status={p.status === 'paid' ? 'ok' : 'warn'} label={p.status === 'paid' ? 'Zaplaceno' : 'K úhradě'} /></>, ...(p.status === 'unpaid' && data.provider.configured ? [<button className="btn small" disabled={!!busy} onClick={() => void openPay(p)}>{busy === p._id ? 'Načítám…' : 'Zaplatit'}</button>] : [])] })}
            />
          </Section>
        </>
      )}
      {pay && pay.c.kind === 'bank_transfer' && (
        <Modal title={`Platba ${money(pay.c.amount)}`} onClose={() => setPay(null)}>
          <div className="pay-box">
            {pay.qr && <img src={pay.qr} alt="QR platba" width={200} height={200} />}
            <div className="kv">
              <div>Účet (IBAN)</div><div className="mono">{pay.c.iban.replace(/(.{4})/g, '$1 ').trim()}</div>
              <div>Příjemce</div><div>{pay.c.accountName}</div>
              <div>Částka</div><div className="num"><strong>{money(pay.c.amount)}</strong></div>
              <div>Variabilní symbol</div><div className="mono"><strong>{pay.c.variableSymbol}</strong></div>
              <div>Splatnost</div><div className="num">{date(pay.p.dueDate)}</div>
            </div>
          </div>
          <p className="muted small">QR kód naskenujte v aplikaci své banky. Po připsání platby se předplatné prodlouží automaticky (párování podle variabilního symbolu může trvat 1–2 pracovní dny).</p>
        </Modal>
      )}
    </>
  );
}
