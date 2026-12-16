# Provoz platformy

## Plánovač
`SCHEDULER_INTERVAL_MS` (výchozí podle konfigurace, `0` = vypnuto) spouští v každém kroku:
- kontrolu expirací a upomínky předplatného,
- kontrolu zdraví (`runHealthCheck`) – výpadek DB a překročené limity zapíše do systémových událostí a pošle výstrahu e-mailem (nejvýše 1× za hodinu pro každou kontrolu),
- automatizace firem (`runAutomations`) – idempotentní díky unikátnímu klíči v kolekci `automationRuns`,
- denní zálohu (`scheduledBackup`), pokud není `BACKUP_SCHEDULE=off`.

Při běhu více instancí jsou upomínky, automatizace i výstrahy chráněné unikátními klíči, takže se neodešlou dvakrát.

## Zálohy
- Formát: všechny kolekce (kromě session a krátkodobých výzev) → EJSON → gzip → AES-256-GCM (klíč z `ENCRYPTION_KEY`) → úložiště (`_backups/…`, lokálně nebo S3).
- Uchovává se posledních 14 záloh. Kontrolní součet SHA-256 je v kolekci `backups`.
- **Ověření** (Superadmin → Zálohy → Ověřit obnovou) obnoví zálohu do dočasné databáze `restore_check_*`, porovná počty záznamů a dočasnou databázi smaže. Doporučeno aspoň jednou týdně.
- **Obnova jedné firmy** nahradí data firmy ve firemních kolekcích stavem ze zálohy a odhlásí její uživatele. Vyžaduje roli superadmin a opsání ID firmy, zapisuje se do auditu.
- Obnova celé databáze se provádí mimo aplikaci: dešifrovat zálohu (`decryptBuffer`), rozbalit gzip a nahrát kolekce přes `mongoimport` nebo skript.
- Mimo aplikaci doporučujeme i zálohy na úrovni MongoDB (snapshoty, Atlas backup).

## Realtime (live podpora)
Server-Sent Events běží v rámci jednoho procesu (`server/src/lib/realtime.ts`). Při více instancích za load balancerem:
- buď zapnout sticky sessions pro `/api/v1/*/support/stream`,
- nebo nahradit lokální EventEmitter sdílenou sběrnicí (MongoDB change streams nad `supportMessages` / Redis pub/sub).
Reverzní proxy nesmí bufferovat odpověď (`X-Accel-Buffering: no` je nastaveno) a timeout spojení musí být delší než 25 s (ping).

## Monitoring
Metriky požadavků se drží v paměti procesu (posledních 120 minut) – po restartu začínají od nuly. Pro dlouhodobou historii připojte externí monitoring (např. Prometheus / uptime služba na `GET /api/v1/health`).

## Funkční přepínače
Kolekce `featureFlags`, jeden dokument na modul. Bez dokumentu platí konfigurace pronájmu. Vyhodnocení: výjimka pro firmu → modul v pronájmu → globální vypnutí → omezení tarifem → postupné nasazení (deterministický hash `modul:tenantId`).
