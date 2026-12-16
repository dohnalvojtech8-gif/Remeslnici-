# Provoz platformy

## Plánovač
`SCHEDULER_INTERVAL_MS` (výchozí podle konfigurace, `0` = vypnuto) spouští v každém kroku:
- kontrolu expirací a upomínky předplatného,
- kontrolu zdraví (`runHealthCheck`) – výpadek DB a překročené limity zapíše do systémových událostí a pošle výstrahu e-mailem (nejvýše 1× za hodinu pro každou kontrolu),
- automatizace firem (`runAutomations`) – idempotentní díky unikátnímu klíči v kolekci `automationRuns`,
- denní zálohu (`scheduledBackup`), pokud není `BACKUP_SCHEDULE=off`,
- automatickou obnovu předplatného (`runAutoRenewal`),
- smazání dat po retenci (`purgeExpiredTenants`).

Při běhu více instancí jsou upomínky, automatizace i výstrahy chráněné unikátními klíči, takže se neodešlou dvakrát.

## Zálohy
- Formát: všechny kolekce (kromě session a krátkodobých výzev) → EJSON → gzip → AES-256-GCM (klíč z `ENCRYPTION_KEY`) → úložiště (`_backups/…`, lokálně nebo S3).
- Uchovává se posledních 14 záloh. Kontrolní součet SHA-256 je v kolekci `backups`.
- **Ověření** (Superadmin → Zálohy → Ověřit obnovou) obnoví zálohu do dočasné databáze `restore_check_*`, porovná počty záznamů a dočasnou databázi smaže. Doporučeno aspoň jednou týdně.
- **Obnova jedné firmy** nahradí data firmy ve firemních kolekcích stavem ze zálohy a odhlásí její uživatele. Vyžaduje roli superadmin a opsání ID firmy, zapisuje se do auditu.
- Obnova celé databáze se provádí mimo aplikaci: dešifrovat zálohu (`decryptBuffer`), rozbalit gzip a nahrát tabulky skriptem (každá kolekce = tabulka `id, doc jsonb`).
- Mimo aplikaci doporučujeme i zálohy na úrovni Supabase (denní zálohy / Point-in-Time Recovery).

## Realtime (live podpora)
Server-Sent Events běží v rámci jednoho procesu (`server/src/lib/realtime.ts`). Při více instancích za load balancerem:
- buď zapnout sticky sessions pro `/api/v1/*/support/stream`,
- nebo nahradit lokální EventEmitter sdílenou sběrnicí (PostgreSQL LISTEN/NOTIFY / Redis pub/sub).
Reverzní proxy nesmí bufferovat odpověď (`X-Accel-Buffering: no` je nastaveno) a timeout spojení musí být delší než 25 s (ping).

## Monitoring
Metriky požadavků se drží v paměti procesu (posledních 120 minut) – po restartu začínají od nuly. Pro dlouhodobou historii připojte externí monitoring (např. Prometheus / uptime služba na `GET /api/v1/health`).

## Funkční přepínače
Kolekce `featureFlags`, jeden dokument na modul. Bez dokumentu platí konfigurace pronájmu. Vyhodnocení: výjimka pro firmu → modul v pronájmu → globální vypnutí → omezení tarifem → postupné nasazení (deterministický hash `modul:tenantId`).

## API klíče a integrační API
- Superadmin → **API klíče** vydá klíč pro konkrétní firmu s rozsahem (`projects:read`, `attendance:read`, `invoices:read`, `expenses:read`) a platností. Klíč (`rk_…`) se zobrazí jen jednou, v databázi je jen HMAC otisk (`TOKEN_PEPPER`).
- Volání: `Authorization: Bearer rk_…` na `GET /api/v1/integration/{projects,attendance,invoices,expenses}`; parametry `from`, `to` (max. 1 rok), `limit` (max. 1000) a `after` (stránkování, vrací `next`).
- Klíč neprojde, pokud je zneplatněný, vypršelý, firma není aktivní nebo je modul firmy vypnutý.

## Servisní odstávky a verze
- Superadmin → **Servis a odstávky**: odstávka max. 48 h, volitelně e-mail všem aktivním firmám (idempotentní). Banner se firmám zobrazuje 7 dní předem (`GET /api/v1/public/maintenance`).
- Režim „jen čtení“: firemní API odmítá změny kódem `503 MAINTENANCE` (kromě podpory). Zaměstnanecká aplikace 503 ukládá do offline fronty.
- Postup aktualizace: naplánovat odstávku → nasadit novou verzi (spustí se `ensureIndexes`, migrace jsou idempotentní) → ověřit `GET /api/v1/health` → zrušit odstávku, pokud skončila dřív.
- Historie nasazení: záznam při každém startu s novou verzí (`APP_VERSION` nebo `package.json`) nebo commitem (`GIT_SHA`, `RENDER_GIT_COMMIT`, `SOURCE_VERSION`).

## Retence a smazání dat
Ukončený pronájem drží data `RETENTION_DAYS` (výchozí 90). Plánovač pak smaže provozní data firmy, soubory, přihlášení, e-mailový log a API klíče a anonymizuje kontakt. Zachová předplatné, platby, historii předplatného, licence a audit. Smazání je nevratné; zálohy se rotují do 14 dnů. Ruční spuštění: Servis → Mazání dat po retenci → Spustit nyní.

## Platby a automatická obnova
- Adaptér `server/src/services/payments.ts`: rozhraní `PaymentProvider` (`checkout`, volitelně `parseWebhook`), registr `registerProvider`, výběr `PAYMENT_PROVIDER`.
- Výchozí `bank_transfer`: QR platba (SPAYD) na `PLATFORM_IBAN`, variabilní symbol RRMM + 6 číslic (unikátní index). Párování převodů zatím ručně (detail firmy → Platby → Označit jako zaplacené).
- **GoPay** (`PAYMENT_PROVIDER=gopay`, `GOPAY_GOID`, `GOPAY_CLIENT_ID`, `GOPAY_CLIENT_SECRET`, `GOPAY_SANDBOX`): firma klikne na Zaplatit → přesměrování na bránu → návrat na `/firma/predplatne`. GoPay posílá notifikaci `GET /api/v1/payments/webhook/gopay?id=…`; server stav vždy ověří dotazem na GoPay (shoda GoID a částky), takže podvržená notifikace nic nezmění. Po návratu z brány se stav navíc ověří hned. Adresa pro notifikace se skládá z `PUBLIC_API_URL` (výchozí `APP_URL`) – musí být veřejně dostupná přes HTTPS.
- Napojení další brány: nová implementace `PaymentProvider` + přístupy v proměnných prostředí; notifikace na `POST /api/v1/payments/webhook/<id>` (bez CSRF, ověření podpisu v adaptéru, opakovaná notifikace nic nezmění).
- Obnova: plánovač `RENEWAL_LEAD_DAYS` (výchozí 14) dní před koncem vystaví platbu u předplatných s `autoRenew` (jedna na období – unikátní index) a pošle šablonu `renewal_payment`. Úhrada obnovovací platby prodlouží předplatné do konce zaplaceného období.

## Vyčtení účtenek
S `ANTHROPIC_API_KEY` posílá aplikace fotku nebo PDF účtenky na `POST /api/v1/company/receipts/extract` (max. 10 MB). Soubor se nikam neukládá, model (`AI_MODEL`, výchozí `claude-opus-5-5`) vrátí návrh, server hodnoty ověří (datum, částka, sazba DPH, IČO). Bez klíče vrací 501 a formulář se vyplňuje ručně.

## Účetní exporty
- ISDOC 6.0.2: Finance → Faktury → detail → Stáhnout ISDOC (jen vystavené, ne stornované).
- POHODA: Finance → Faktury → Export Pohoda (XML `dataPack` vydaných faktur za období; sazby 21 % = `high`, 12 % = `low`).
