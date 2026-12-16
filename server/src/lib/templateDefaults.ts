import type { TemplateKey } from '../types.js';

/** Proměnné dostupné ve všech šablonách týkajících se pronájmu. */
const TENANT_VARS = ['companyName', 'contactName', 'tenantId', 'email', 'planName', 'expiresAt', 'appUrl', 'employeeAppUrl'];

export const TEMPLATE_META: Record<TemplateKey, { name: string; variables: string[]; category: 'service' | 'security' | 'marketing' }> = {
  tenant_created: { name: 'Nový pronájem', variables: [...TENANT_VARS], category: 'service' },
  activation_instructions: {
    name: 'Aktivační instrukce',
    variables: [...TENANT_VARS, 'activationKey', 'activationUrl', 'licenseId'],
    category: 'service',
  },
  activation_code: { name: 'Ověřovací kód aktivace', variables: ['companyName', 'code', 'validMinutes'], category: 'security' },
  activation_confirmed: { name: 'Potvrzení aktivace', variables: [...TENANT_VARS, 'ownerName', 'loginUrl'], category: 'service' },
  expiration_reminder: { name: 'Připomenutí expirace', variables: [...TENANT_VARS, 'daysLeft'], category: 'service' },
  payment_overdue: { name: 'Neuhrazené předplatné', variables: [...TENANT_VARS, 'amount', 'dueDate'], category: 'service' },
  subscription_extended: { name: 'Prodloužení předplatného', variables: [...TENANT_VARS, 'previousExpiresAt'], category: 'service' },
  account_suspended: { name: 'Pozastavení účtu', variables: [...TENANT_VARS, 'reason'], category: 'service' },
  account_restored: { name: 'Obnovení účtu', variables: [...TENANT_VARS], category: 'service' },
  password_reset: { name: 'Obnovení hesla', variables: ['name', 'resetUrl', 'validMinutes'], category: 'security' },
  plan_changed: { name: 'Změna tarifu', variables: [...TENANT_VARS, 'previousPlanName'], category: 'service' },
  bulk_message: { name: 'Hromadná zpráva', variables: [...TENANT_VARS, 'message'], category: 'marketing' },
  employee_invitation: { name: 'Pozvánka zaměstnance', variables: ['companyName', 'firstName', 'inviteUrl', 'validHours', 'employeeAppUrl'], category: 'service' },
  renewal_payment: { name: 'Platba za obnovu předplatného', variables: [...TENANT_VARS, 'amount', 'dueDate', 'periodTo', 'variableSymbol', 'paymentUrl'], category: 'service' },
  notification: { name: 'Upozornění z firemního systému', variables: ['companyName', 'firstName', 'title', 'message', 'linkUrl'], category: 'service' },
};

export const TEMPLATE_DEFAULTS: Record<TemplateKey, { subject: string; body: string }> = {
  tenant_created: {
    subject: 'Vítejte na platformě Řemeslníci – {{companyName}}',
    body: `Dobrý den, {{contactName}},

pro společnost **{{companyName}}** jsme připravili firemní prostředí na platformě Řemeslníci.

- ID pronájmu: {{tenantId}}
- Tarif: {{planName}}
- Předplatné platné do: {{expiresAt}}

Aktivační instrukce vám zašleme v samostatném e-mailu.`,
  },
  activation_instructions: {
    subject: 'Aktivace firemního prostředí {{companyName}}',
    body: `Dobrý den, {{contactName}},

vaše firemní prostředí je připraveno k aktivaci. Aktivační klíč je **jednorázový** – po použití jej již nelze znovu použít.

Aktivační klíč: **{{activationKey}}**

[[Aktivovat firemní prostředí|{{activationUrl}}]]

Postup:
- Otevřete aktivační odkaz nebo stránku {{appUrl}}/aktivace
- Zadejte aktivační klíč
- Potvrďte ověřovací kód zaslaný na tento e-mail
- Vytvořte si majitelský účet a heslo

Zaměstnanecká aplikace ke stažení: [{{employeeAppUrl}}]({{employeeAppUrl}})

Zaměstnance budete zvát samostatnými pozvánkami – aktivační klíč jim prosím nepředávejte.`,
  },
  activation_code: {
    subject: 'Ověřovací kód: {{code}}',
    body: `Dobrý den,

pro aktivaci prostředí **{{companyName}}** zadejte ověřovací kód:

**{{code}}**

Kód je platný {{validMinutes}} minut. Pokud jste aktivaci nezahájili, e-mail ignorujte.`,
  },
  activation_confirmed: {
    subject: 'Firemní prostředí {{companyName}} je aktivní',
    body: `Dobrý den, {{ownerName}},

aktivace proběhla úspěšně. Majitelský účet je propojen s prostředím **{{companyName}}** ({{tenantId}}).

[[Přihlásit se|{{loginUrl}}]]`,
  },
  expiration_reminder: {
    subject: 'Předplatné {{companyName}} vyprší za {{daysLeft}} dní',
    body: `Dobrý den, {{contactName}},

předplatné tarifu **{{planName}}** pro {{companyName}} vyprší **{{expiresAt}}** (zbývá {{daysLeft}} dní).

Pro prodloužení nás prosím kontaktujte. Data vaší firmy zůstávají zachována.`,
  },
  payment_overdue: {
    subject: 'Neuhrazená platba – {{companyName}}',
    body: `Dobrý den, {{contactName}},

evidujeme neuhrazenou platbu ve výši **{{amount}}** se splatností {{dueDate}}.

Prosíme o úhradu, aby nedošlo k omezení přístupu.`,
  },
  renewal_payment: {
    subject: 'Obnova předplatného {{companyName}} – platba {{amount}}',
    body: `Dobrý den, {{contactName}},

předplatné tarifu **{{planName}}** se {{dueDate}} automaticky obnoví do {{periodTo}}.

Částka k úhradě: **{{amount}}**, variabilní symbol **{{variableSymbol}}**, splatnost {{dueDate}}.

Platební údaje i QR platbu najdete v aplikaci: {{paymentUrl}}

Po připsání platby se předplatné prodlouží samo. Automatickou obnovu lze vypnout u správce platformy.`,
  },
  subscription_extended: {
    subject: 'Předplatné {{companyName}} bylo prodlouženo',
    body: `Dobrý den, {{contactName}},

předplatné bylo prodlouženo. Nová platnost: **{{expiresAt}}** (dříve {{previousExpiresAt}}).`,
  },
  account_suspended: {
    subject: 'Účet {{companyName}} byl pozastaven',
    body: `Dobrý den, {{contactName}},

přístup k firemnímu prostředí **{{companyName}}** byl pozastaven.

Důvod: {{reason}}

Vaše data nebyla smazána. Po vyřešení bude přístup obnoven.`,
  },
  account_restored: {
    subject: 'Účet {{companyName}} byl obnoven',
    body: `Dobrý den, {{contactName}},

přístup k firemnímu prostředí **{{companyName}}** byl obnoven. Platnost předplatného: {{expiresAt}}.`,
  },
  password_reset: {
    subject: 'Obnovení hesla',
    body: `Dobrý den, {{name}},

obdrželi jsme žádost o obnovení hesla. Odkaz je platný {{validMinutes}} minut a lze jej použít jen jednou.

[[Nastavit nové heslo|{{resetUrl}}]]

Pokud jste o obnovení nežádali, e-mail ignorujte.`,
  },
  plan_changed: {
    subject: 'Změna tarifu – {{companyName}}',
    body: `Dobrý den, {{contactName}},

tarif vašeho předplatného byl změněn z {{previousPlanName}} na **{{planName}}**.`,
  },
  bulk_message: {
    subject: 'Informace pro {{companyName}}',
    body: `Dobrý den, {{contactName}},

{{message}}`,
  },
  employee_invitation: {
    subject: 'Pozvánka do týmu {{companyName}}',
    body: `Dobrý den, {{firstName}},

firma **{{companyName}}** vás zve do své aplikace pro řízení staveb a práce.

[[Přijmout pozvánku|{{inviteUrl}}]]

Pozvánka je osobní, lze ji použít jen jednou a platí {{validHours}} hodin.

Aplikaci pro zaměstnance najdete na [{{employeeAppUrl}}]({{employeeAppUrl}}).`,
  },
  notification: {
    subject: '{{title}}',
    body: `Dobrý den, {{firstName}},

{{message}}

[[Otevřít|{{linkUrl}}]]`,
  },
};
