import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { requirePerm } from '../lib/permissions.js';
import { dayEnd, dayStart } from '../lib/projectAccess.js';
import { parse, zDate } from '../lib/validate.js';
import type { Invoice } from '../types.js';
import { invoiceScope, loadInvoice } from './invoices.js';

/**
 * Účetní exporty (sekce 13): ISDOC 6.0.2 (český standard e-faktury, načte ho
 * většina účetních programů) a XML pro import vydaných faktur do Pohody.
 */
export const accountingRouter = Router();

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const d = (x: Date) => x.toISOString().slice(0, 10);
const n2 = (x: number) => (Math.round(x * 100) / 100).toFixed(2);
const r2 = (x: number) => Math.round(x * 100) / 100;

/** „Lipová 12, 460 01 Liberec“ → ulice, číslo, PSČ, obec (jinak celá adresa jako ulice). */
export function splitAddress(a?: string | null) {
  const s = (a ?? '').trim();
  const m = /^(.*?)\s+(\d+[\w/]*)\s*,\s*(\d{3}\s?\d{2})\s+(.+)$/.exec(s);
  if (m) return { street: m[1], number: m[2], zip: m[3].replace(/\s/g, ''), city: m[4] };
  const m2 = /^(.*?),\s*(\d{3}\s?\d{2})\s+(.+)$/.exec(s);
  if (m2) return { street: m2[1], number: '', zip: m2[2].replace(/\s/g, ''), city: m2[3] };
  return { street: s, number: '', zip: '', city: '' };
}

/** Deterministické UUID faktury (stejná faktura = stejné UUID při opakovaném exportu). */
function invoiceUuid(i: Invoice) {
  const h = crypto.createHash('sha256').update(`${i.tenantId}:${i._id!.toHexString()}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

function party(p: { name: string; ico?: string | null; dic?: string | null; address?: string | null }) {
  const a = splitAddress(p.address);
  return `<Party>
      <PartyIdentification><ID>${esc(p.ico ?? '')}</ID></PartyIdentification>
      <PartyName><Name>${esc(p.name)}</Name></PartyName>
      <PostalAddress><StreetName>${esc(a.street)}</StreetName><BuildingNumber>${esc(a.number)}</BuildingNumber><CityName>${esc(a.city)}</CityName><PostalZone>${esc(a.zip)}</PostalZone><Country><IdentificationCode>CZ</IdentificationCode><Name>Česká republika</Name></Country></PostalAddress>
      ${p.dic ? `<PartyTaxScheme><CompanyID>${esc(p.dic)}</CompanyID><TaxScheme>VAT</TaxScheme></PartyTaxScheme>` : ''}
    </Party>`;
}

export function isdocXml(i: Invoice): string {
  if (!i.number || !i.supplier) throw badRequest('DRAFT', 'ISDOC lze vytvořit jen z vystavené faktury');
  const s = i.supplier;
  const lines = i.items.map((it, k) => {
    const base = r2(it.qty * it.unitPrice);
    const rate = i.vatPayer ? it.vatRate : 0;
    const vat = r2((base * rate) / 100);
    return `<InvoiceLine>
      <ID>${k + 1}</ID>
      <InvoicedQuantity unitCode="${esc(it.unit)}">${it.qty}</InvoicedQuantity>
      <LineExtensionAmount>${n2(base)}</LineExtensionAmount>
      <LineExtensionAmountTaxInclusive>${n2(base + vat)}</LineExtensionAmountTaxInclusive>
      <LineExtensionTaxAmount>${n2(vat)}</LineExtensionTaxAmount>
      <UnitPrice>${n2(it.unitPrice)}</UnitPrice>
      <UnitPriceTaxInclusive>${n2(it.unitPrice * (1 + rate / 100))}</UnitPriceTaxInclusive>
      <ClassifiedTaxCategory><Percent>${rate}</Percent><VATCalculationMethod>0</VATCalculationMethod></ClassifiedTaxCategory>
      <Item><Description>${esc(it.text)}</Description></Item>
    </InvoiceLine>`;
  }).join('\n    ');
  const byRate = i.vatPayer ? i.totals.byRate : [{ rate: 0, base: i.totals.base, vat: 0 }];
  const sub = byRate.map((r) => `<TaxSubTotal>
      <TaxableAmount>${n2(r.base)}</TaxableAmount><TaxAmount>${n2(r.vat)}</TaxAmount><TaxInclusiveAmount>${n2(r.base + r.vat)}</TaxInclusiveAmount>
      <AlreadyClaimedTaxableAmount>0.00</AlreadyClaimedTaxableAmount><AlreadyClaimedTaxAmount>0.00</AlreadyClaimedTaxAmount><AlreadyClaimedTaxInclusiveAmount>0.00</AlreadyClaimedTaxInclusiveAmount>
      <DifferenceTaxableAmount>${n2(r.base)}</DifferenceTaxableAmount><DifferenceTaxAmount>${n2(r.vat)}</DifferenceTaxAmount><DifferenceTaxInclusiveAmount>${n2(r.base + r.vat)}</DifferenceTaxInclusiveAmount>
      <TaxCategory><Percent>${r.rate}</Percent></TaxCategory>
    </TaxSubTotal>`).join('\n    ');
  const acc = /^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/.exec((s.bankAccount ?? '').replace(/\s/g, ''));
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="http://isdoc.cz/namespace/2013" version="6.0.2">
  <DocumentType>1</DocumentType>
  <ID>${esc(i.number)}</ID>
  <UUID>${invoiceUuid(i)}</UUID>
  <IssuingSystem>Řemeslníci</IssuingSystem>
  <IssueDate>${d(i.issueDate)}</IssueDate>
  <TaxPointDate>${d(i.taxableDate)}</TaxPointDate>
  <VATApplicable>${i.vatPayer}</VATApplicable>
  <ElectronicPossibilityAgreementReference></ElectronicPossibilityAgreementReference>
  ${i.note ? `<Note>${esc(i.note)}</Note>` : ''}
  <LocalCurrencyCode>CZK</LocalCurrencyCode>
  <CurrRate>1</CurrRate>
  <RefCurrRate>1</RefCurrRate>
  <AccountingSupplierParty>
    ${party(s)}
  </AccountingSupplierParty>
  <AccountingCustomerParty>
    ${party(i.customer)}
  </AccountingCustomerParty>
  <InvoiceLines>
    ${lines}
  </InvoiceLines>
  <TaxTotal>
    ${sub}
    <TaxAmount>${n2(i.totals.vat)}</TaxAmount>
  </TaxTotal>
  <LegalMonetaryTotal>
    <TaxExclusiveAmount>${n2(i.totals.base)}</TaxExclusiveAmount>
    <TaxInclusiveAmount>${n2(i.totals.total)}</TaxInclusiveAmount>
    <AlreadyClaimedTaxExclusiveAmount>0.00</AlreadyClaimedTaxExclusiveAmount>
    <AlreadyClaimedTaxInclusiveAmount>0.00</AlreadyClaimedTaxInclusiveAmount>
    <DifferenceTaxExclusiveAmount>${n2(i.totals.base)}</DifferenceTaxExclusiveAmount>
    <DifferenceTaxInclusiveAmount>${n2(i.totals.total)}</DifferenceTaxInclusiveAmount>
    <PayableRoundingAmount>0.00</PayableRoundingAmount>
    <PaidDepositsAmount>0.00</PaidDepositsAmount>
    <PayableAmount>${n2(i.totals.total)}</PayableAmount>
  </LegalMonetaryTotal>
  <PaymentMeans>
    <Payment>
      <PaidAmount>${n2(i.totals.total)}</PaidAmount>
      <PaymentMeansCode>42</PaymentMeansCode>
      <Details>
        <PaymentDueDate>${d(i.dueDate)}</PaymentDueDate>
        <ID>${esc(acc ? (acc[1] ? `${acc[1]}-${acc[2]}` : acc[2]) : '')}</ID>
        <BankCode>${esc(acc?.[3] ?? '')}</BankCode>
        <Name></Name>
        <IBAN>${esc((s.iban ?? '').replace(/\s/g, ''))}</IBAN>
        <BIC></BIC>
        <VariableSymbol>${esc(i.variableSymbol ?? '')}</VariableSymbol>
      </Details>
    </Payment>
  </PaymentMeans>
</Invoice>
`.replace(/\n\s*\n/g, '\n');
}

/** Sazba DPH pro Pohodu: 21 % = high, 12 % = low (od 2024 jediná snížená), 0 % = none. */
const pohodaRate = (r: number) => (r === 21 ? 'high' : r === 12 ? 'low' : 'none');

export function pohodaXml(list: Invoice[], ico: string): string {
  const items = list.map((i) => {
    const a = splitAddress(i.customer.address);
    const det = i.items.map((it) => `        <inv:invoiceItem>
          <inv:text>${esc(it.text.slice(0, 90))}</inv:text>
          <inv:quantity>${it.qty}</inv:quantity>
          <inv:unit>${esc(it.unit.slice(0, 10))}</inv:unit>
          <inv:payVAT>false</inv:payVAT>
          <inv:rateVAT>${i.vatPayer ? pohodaRate(it.vatRate) : 'none'}</inv:rateVAT>
          <inv:homeCurrency><typ:unitPrice>${n2(it.unitPrice)}</typ:unitPrice></inv:homeCurrency>
        </inv:invoiceItem>`).join('\n');
    return `  <dat:dataPackItem id="${esc(i.number)}" version="2.0">
    <inv:invoice version="2.0">
      <inv:invoiceHeader>
        <inv:invoiceType>issuedInvoice</inv:invoiceType>
        <inv:number><typ:numberRequested>${esc(i.number)}</typ:numberRequested></inv:number>
        <inv:symVar>${esc(i.variableSymbol ?? '')}</inv:symVar>
        <inv:date>${d(i.issueDate)}</inv:date>
        <inv:dateTax>${d(i.taxableDate)}</inv:dateTax>
        <inv:dateDue>${d(i.dueDate)}</inv:dateDue>
        <inv:text>${esc((i.items[0]?.text ?? 'Fakturujeme Vám').slice(0, 240))}</inv:text>
        <inv:partnerIdentity>
          <typ:address>
            <typ:company>${esc(i.customer.name.slice(0, 255))}</typ:company>
            <typ:city>${esc(a.city)}</typ:city>
            <typ:street>${esc(`${a.street} ${a.number}`.trim())}</typ:street>
            <typ:zip>${esc(a.zip)}</typ:zip>
            <typ:ico>${esc(i.customer.ico ?? '')}</typ:ico>
            <typ:dic>${esc(i.customer.dic ?? '')}</typ:dic>
          </typ:address>
        </inv:partnerIdentity>
        <inv:paymentType><typ:paymentType>draft</typ:paymentType></inv:paymentType>
        ${i.note ? `<inv:note>${esc(i.note)}</inv:note>` : ''}
      </inv:invoiceHeader>
      <inv:invoiceDetail>
${det}
      </inv:invoiceDetail>
      <inv:invoiceSummary><inv:roundingDocument>none</inv:roundingDocument></inv:invoiceSummary>
    </inv:invoice>
  </dat:dataPackItem>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<dat:dataPack id="remeslnici-${Date.now()}" ico="${esc(ico)}" application="Remeslnici" version="2.0" note="Vydané faktury" xmlns:dat="http://www.stormware.cz/schema/version_2/data.xsd" xmlns:inv="http://www.stormware.cz/schema/version_2/invoice.xsd" xmlns:typ="http://www.stormware.cz/schema/version_2/type.xsd">
${items}
</dat:dataPack>
`.replace(/\n\s*\n/g, '\n');
}

accountingRouter.get('/invoices/:id/isdoc', requirePerm('invoices:export'), async (req, res) => {
  const i = await loadInvoice(req);
  if (i.status === 'draft' || !i.number) throw badRequest('NOT_ISSUED', 'ISDOC lze stáhnout jen u vystavené faktury');
  if (i.status === 'cancelled') throw badRequest('CANCELLED', 'Stornovanou fakturu nelze exportovat do ISDOC');
  const xml = isdocXml(i);
  await audit(req.actor!, 'invoice.exported', { tenantId: req.tenant!._id, target: i._id!.toHexString(), ip: req.ip, detail: { format: 'isdoc' } });
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="faktura-${i.number}.isdoc"`);
  res.send(xml);
});

accountingRouter.get('/accounting-export', requirePerm('invoices:export'), async (req, res) => {
  const q = parse(z.object({ format: z.enum(['pohoda']).default('pohoda'), from: zDate, to: zDate }), req.query);
  const list = await req.scope!.find<Invoice>('invoices', { ...(await invoiceScope(req)), status: { $in: ['issued', 'paid'] as Invoice['status'][] }, issueDate: { $gte: dayStart(q.from), $lte: dayEnd(q.to) } }).sort({ number: 1 }).toArray();
  if (!list.length) throw badRequest('EMPTY', 'V období nejsou žádné vystavené faktury');
  const xml = pohodaXml(list, req.tenant!.ico);
  await audit(req.actor!, 'accounting.exported', { tenantId: req.tenant!._id, ip: req.ip, detail: { format: q.format, from: q.from, to: q.to, count: list.length } });
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="pohoda-faktury-${d(q.from)}-${d(q.to)}.xml"`);
  res.send(xml);
});
