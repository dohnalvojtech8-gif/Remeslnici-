# Firemní systém – Etapy 2 a 3

## Oprávnění
- Oprávnění mají tvar `zdroj:akce` (např. `projects:assign`). Definice: `server/src/lib/permissions.ts`.
- Zdroje navázané na modul (plánování, docházka, materiál, finance, faktury) jsou nedostupné, pokud firma modul nemá (tarif, konfigurace SUPERADMIN, funkční přepínač) – i pro majitele.
- Middleware `requirePerm()` kontroluje modul i oprávnění na serveru; frontend oprávnění jen zobrazuje.
- Rozsah staveb role: `all` nebo `assigned`. Pro `assigned` vrací `projectFilter()` jen stavby, kde je uživatel přiřazen (kdykoli) nebo je stavbyvedoucím. Nepřístupná stavba vrací 404, aby se neprozradila její existence.

## Stavby (`/api/v1/company/projects`)
| Metoda | Cesta | Oprávnění |
|---|---|---|
| GET | `/projects?status&search&deadline` | `projects:view` + rozsah |
| POST | `/projects` | `projects:create` (limit otevřených staveb tarifu) |
| GET/PATCH/DELETE | `/projects/:id` | view / update / delete + rozsah; smazat lze jen stavbu bez navázaných dat |
| POST | `/projects/:id/status` | `projects:update`; uzavřít smí vedení (rozsah all) nebo stavbyvedoucí stavby |
| GET | `/projects/:id/history` | `projects:view` |
| GET/POST | `/projects/:id/assignments` | view / `projects:assign`; kolize → 409 `COLLISION` s detaily, potvrzení `confirm: true` |
| PATCH/DELETE | `/assignments/:id` | `projects:assign` |
| GET/POST | `/projects/:id/tasks`, PATCH/DELETE `/tasks/:id`, GET `/tasks/mine` | `tasks:*`; řešitel smí měnit stav |

Stav termínu (`deadline`): `neutral`, `warning` (≤ 7 dní), `overdue`, `done`. Počítá se při čtení, stav stavby se tím nemění.

## Plánování
- `GET /planning?from&to` (max. 62 dní) – zaměstnanci, přiřazení, nepřítomnosti, denní vytížení, kolize. Přiřazení na stavby mimo rozsah uživatele se zobrazují jen jako „obsazeno“.
- `POST /planning/move` – přesun přiřazení (den, zaměstnanec, stavba).
- `GET/POST /leaves`, `POST /leaves/:id/decision`, `DELETE /leaves/:id` – plánovač zapisuje schválené nepřítomnosti, ostatní podávají žádost.

## Upozornění
`notify()` (`server/src/lib/notify.ts`) zapíše upozornění do kolekce `notifications` a pošle e-mail šablonou `notification` uživatelům s účtem. API: `GET /notifications`, `POST /notifications/read`.

## Soubory
- `POST /files?kind=project&id=…&category=photo|document` – tělo požadavku je obsah souboru, typ v `Content-Type`.
- Povolené typy: JPEG, PNG, WebP, HEIC, PDF, DOCX, XLSX, TXT, audio (WebM, OGG, M4A, MP3, WAV). Obsah se ověřuje podle signatury souboru.
- Úložiště: `STORAGE_DRIVER=local` (`STORAGE_DIR`) nebo `s3` (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`), šifrování na straně serveru. Klíče: `{tenantId}/{YYYY-MM}/{uuid}.{ext}`.
- Přístup k souboru se odvozuje od entity (`registerFileAccess`). Smazání je měkké v metadatech, data se z úložiště odstraní.
