# Řemeslníci – SaaS platforma pro řemeslníky a stavební firmy

Multi-tenant SaaS: jeden centrální **SUPERADMIN**, jeden backend a oddělená firemní prostředí (tenanti) provozovaná z jednoho zdrojového kódu.

**Stav:** Etapa 1 – CORE (SUPERADMIN, přihlášení, tenanti, licence, aktivace, předplatná, individuální ceny, e-mailové šablony, hromadné e-maily, QR kódy). Podrobnosti v [CHANGELOG.md](CHANGELOG.md) a [docs/architektura.md](docs/architektura.md).

## Struktura

```
server/   Node.js + TypeScript, Express 5, REST API /api/v1, MongoDB
web/      React + TypeScript (Vite) – SUPERADMIN, aktivace, firemní rozhraní
docs/     dokumentace
```

## Požadavky

- Node.js 20+ (CI používá 22)
- MongoDB 6+ (pro vývoj stačí lokální instance)

## Spuštění pro vývoj

```bash
npm install
# 1) MongoDB na mongodb://127.0.0.1:27017 (nebo nastavte MONGO_URL)
# 2) první administrátor (heslo se zadá interaktivně)
npm run create-superadmin -w server -- --email vy@firma.cz --name "Jméno Příjmení"
# 3) API (port 4000) a frontend (port 5173, proxy na /api)
npm run dev:server
npm run dev:web
```

Otevřete `http://localhost:5173/admin`. Při prvním přihlášení je povinné nastavit dvoufaktorové ověření (Google Authenticator, Microsoft Authenticator, 1Password…).

Ve vývoji (`MAIL_TRANSPORT=log`, výchozí mimo produkci) se e-maily neodesílají – ukládají se do databáze a jejich obsah lze zobrazit v **Audit → Odeslané e-maily** (např. aktivační kód).

### Typický průchod

1. **Nastavení → Tarify** – založte alespoň jeden tarif (bez něj nelze vytvořit pronájem; žádná ukázková data se nezakládají).
2. **Nový pronájem** – průvodce v 6 krocích vytvoří tenanta, předplatné a licenci, vygeneruje QR kódy a PDF návod a odešle zákazníkovi instrukce.
3. Zákazník otevře aktivační odkaz (`/aktivace`), zadá klíč a ověřovací kód z e-mailu a vytvoří majitelský účet.

## Testy

```bash
npm test          # Vitest + MongoDB (mongodb-memory-server)
npm run typecheck
```

`mongodb-memory-server` si binárku MongoDB stáhne automaticky. V prostředí bez přístupu na `fastdl.mongodb.org` nastavte `MONGOMS_SYSTEM_BINARY=/cesta/k/mongod` nebo `TEST_MONGO_URL=mongodb://…` (použije se běžící instance; každý testovací soubor si vytvoří a smaže vlastní databázi).

## Produkce

```bash
npm ci && npm run build
NODE_ENV=production node server/dist/index.js   # servíruje API i sestavený frontend z web/dist
```

Proměnné prostředí viz [.env.example](.env.example). V produkci jsou povinné `TOKEN_PEPPER` a `ENCRYPTION_KEY` (min. 32 znaků) – **jejich změna zneplatní všechny vydané aktivační klíče a nastavená 2FA**, proto je zálohujte. Provozujte za HTTPS (`COOKIE_SECURE=true`) a za reverzní proxy nastavte `TRUST_PROXY=true`.
