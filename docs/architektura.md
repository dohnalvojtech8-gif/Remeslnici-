# Architektura – Etapa 1

## 1. Multi-tenant model

- Jedna databáze Supabase (PostgreSQL), schéma `app`: každá kolekce je tabulka `(id, seq, doc jsonb)` se zapnutým Row Level Security bez politik, takže přes veřejné API Supabase (anon/authenticated) není dostupná. Přístup má jen server (`server/src/lib/docstore.ts`). Každý firemní dokument nese `tenantId` (= `_id` v kolekci `tenants`, tvar `T-XXXXXXXX`).
- **Izolace je vynucena na serveru**:
  - Firemní uživatel má session (httpOnly cookie, hash tokenu v kolekci `sessions`), ve které je uložen `tenantId`. Middleware `requireTenantUser` načte uživatele i tenanta výhradně podle session a pustí dál jen aktivní pronájem.
  - Všechny dotazy firemního API jdou přes `tenantScope(tenantId)` (`server/src/db.ts`), který do každého filtru i zapisovaného dokumentu vloží `tenantId` ze session (hodnota z klienta je přepsána) a zakazuje změnu `tenantId`.
  - Neexistující i cizí záznam vrací stejně 404.
- SUPERADMIN API (`/api/v1/admin/*`) používá oddělenou session (jiná cookie), vyžaduje 2FA a každý přístup k detailu/exportu firmy zapisuje do auditu.

## 2. Bezpečnost

| Oblast | Řešení |
|---|---|
| Hesla | scrypt (N=2^15) se solí |
| 2FA | TOTP (RFC 6238), tajemství šifrováno AES-256-GCM, kód nelze použít dvakrát, povinné pro administrátory |
| Brute-force | zámek účtu po 5 chybách (15 min), rate limit na přihlášení/aktivaci, stejná odpověď pro neexistující účet |
| Session | náhodný 256bit token, v DB jen HMAC hash, httpOnly + SameSite=Strict cookie, TTL index |
| CSRF | SameSite=Strict + povinná hlavička `X-Requested-With: remeslnici` u změnových požadavků |
| Aktivační klíče | 125 bitů entropie, v DB jen HMAC-SHA256 (s pepperem), API výpisy hash nikdy nevrací, klíč v odkazu je ve fragmentu `#` (neodesílá se na server) |
| Jednorázovost | atomický přechod licence `issued → activated` (`findOneAndUpdate`), při selhání kompenzace |
| Obnova hesla | jednorázový token (hash v DB), platnost 60 min, po použití odhlášení všech relací |
| Audit | kolekce `auditLogs` jen pro zápis; historie předplatného s řetězcem hashů (`prevHash`, `hash`, unikátní `(tenantId, seq)`) a ověřením integrity |
| HTTP | helmet (bezpečnostní hlavičky), limit velikosti těla, validace vstupů (zod) |

## 3. Datové kolekce (Etapa 1)

`admins`, `users`, `sessions`, `loginEvents`, `plans`, `tenants`, `subscriptions`, `subscriptionHistory`, `payments`, `licenses`, `activationEvents`, `activationChallenges`, `emailTemplates`, `emailTemplateVersions`, `emailLog`, `bulkJobs`, `auditLogs`, `passwordResets`, `settings`. Indexy se zakládají při startu (`ensureIndexes`).

## 4. Životní cyklus pronájmu

```
pending_activation ──aktivace──▶ active ──expirace──▶ expired
        │                          │  ▲                  │
        └──────pozastavení──▶ suspended ─obnovení─┘   prodloužení ─▶ active
                    (z libovolného stavu) ──ukončení──▶ terminated (data do konce retence)
```

Pozastavení ani expirace nemažou data. Obnovení vrátí stav podle aktivace a platnosti předplatného.

## 5. REST API (v1)

Veřejné: `POST /activation/verify`, `POST /activation/complete`, `GET /public/qr/employee-app.(svg|png)`, `GET /health`.

Firma: `POST /auth/login|logout`, `POST /auth/password-reset/(request|confirm)`, `GET /company/me`, `GET /company/users[/:id]`.

SUPERADMIN (`/admin`):
- `auth/login`, `auth/login/mfa`, `auth/logout`, `auth/me`, `auth/2fa/(setup|enable)`, `auth/password`, `auth/password-reset/*`, `auth/dashboard-layout`
- `admins` (superadmin), `plans`
- `tenants` – seznam, vytvoření, detail, úprava, `config`, `change-plan`, `pricing`, `extend`, `shorten`, `suspend`, `restore`, `terminate`, `history`, `history/note`, `licenses`, `payments` (+ `paid`, `remind`), `logins`, `emails`, `audit`, `export`, `install-package/(qr|pdf|send)`
- `dashboard`, `dashboard/search`, `email-templates` (+ `preview`, `activate`, `test`, `restore-default`), `bulk/(preview|execute|jobs)`, `audit`, `login-events`, `email-log`, `licenses`, `subscriptions`, `settings/reminders`, `scheduler/run`

Chyby mají tvar `{ "error": { "code": "…", "message": "…", "details"?: … } }`.

## 6. Hromadné operace

1. `POST /bulk/preview` vrátí seznam dotčených firem (s důvody přeskočení) a potvrzovací token = HMAC(admin, parametry, přesný seznam ID, čas).
2. `POST /bulk/execute` provede operaci jen pro shodný seznam a parametry, token platí 30 min a lze ho použít jednou (unikátní hash v `bulkJobs`). Způsobilost se ověří znovu v okamžiku provedení. E-maily mají idempotentní klíč `bulk:{job}:{tenant}`.

## 7. Co není v Etapě 1

Firemní dashboard, zaměstnanci, role a oprávnění (Etapa 2); stavby (3); pracovní procesy (4); finance (5); live podpora, technický monitoring s alerty, funkční přepínače a partnerské nabídky (6). Řízené mazání dat po uplynutí retence je připraveno datově (`retentionUntil`), samotný mazací proces přijde s Etapou 2, kdy budou existovat všechny firemní kolekce.
