# Záznam změn

Formát vychází z [Keep a Changelog](https://keepachangelog.com/cs/1.1.0/), verze dle [SemVer](https://semver.org/lang/cs/).

## [0.1.0] – 2026-12-16 · Etapa 1 – CORE

### Přidáno
- **Multi-tenant architektura**: každý firemní záznam nese `tenantId`; firemní API pracuje výhradně přes `tenantScope()`, které tenantId bere ze serverové session a přepisuje jakýkoli tenantId z požadavku.
- **SUPERADMIN přihlášení** s povinným dvoufaktorovým ověřením (TOTP, šifrované tajemství, ochrana proti opakovanému použití kódu), uzamčením účtu po 5 chybných pokusech, rate limitingem, bezpečnou obnovou hesla (jednorázový token) a evidencí přihlášení.
- **Správa administrátorů** (role superadmin/admin, pozvánka e-mailem, deaktivace, reset 2FA).
- **Tarify** (ceny, moduly, limity).
- **Správa pronájmů**: seznam s filtry, detail (profil, konfigurace, předplatné, historie, licence, platby, přihlášení, e-maily, audit), úprava údajů, konfigurace vzhledu a modulů (omezeno tarifem), export dat, pozastavení/obnovení (bez mazání dat, s odhlášením uživatelů), bezpečné ukončení s retenční lhůtou.
- **Průvodce novým pronájmem** v 6 krocích (údaje firmy, předplatné, konfigurace, licence, instalační balíček, odeslání).
- **Licence**: jednorázové aktivační klíče (125 bitů entropie), ukládané jen jako HMAC-SHA256 hash, nikdy nevraceny v API výpisech; vystavení nové licence zneplatní nepoužité klíče.
- **Aktivace zákazníka**: ověření licence a platnosti pronájmu, ověřovací kód na e-mail firmy (omezený počet pokusů), vytvoření majitelského účtu, atomická jednorázová spotřeba klíče, aktivační historie.
- **Předplatné a individuální ceny**: měsíční/roční cena, sleva, zkušební období, platnost ceny, jednorázový poplatek, licencovaní zaměstnanci, limity; prodloužení, zkrácení, změna tarifu, evidence plateb a upomínky plateb.
- **Neměnná historie předplatného** s řetězcem hashů a ověřením integrity.
- **Auditní protokol** (jen zápis) včetně auditovaného přístupu administrátora k zákaznickým datům.
- **E-mailové šablony**: 12 šablon, editor s proměnnými, logem, barvou, odkazy a tlačítky, varianty, živý náhled, testovací e-mail, historie verzí; bezpečné vykreslování (escapování, jen http/https odkazy).
- **Hromadné operace**: e-maily, upomínky, prodloužení, změna tarifu, pozastavení, obnovení – vždy s náhledem dotčených firem a potvrzovacím tokenem vázaným na přesný seznam; jednorázové provedení, respektování souhlasu s obchodními sděleními.
- **Automatické upomínky expirace** (výchozí 14/7/3/0/−1 dní, globálně i pro konkrétní firmu), idempotentní odesílání, automatické označování expirovaných pronájmů.
- **QR kódy a instalační balíček**: veřejný stabilní QR kód zaměstnanecké aplikace, soukromý QR kód aktivace, PDF instalační návod.
- **Dashboard SUPERADMIN** s nastavitelnými widgety (pořadí, velikost, skrytí, období), MRR/ARR, expirace, neuhrazené platby, registrace, aktivity a technický stav; globální vyhledávání.
- **Frontend** v React + TypeScript s vlastní vizuální identitou „Industrial Editorial“, responzivní (desktop, notebook, tablet, mobil 390/360 px – na mobilu seznamy místo tabulek).
- Základ firemního rozhraní: přihlášení majitele, obnova hesla, úvodní stránka firmy.
- Testy (Vitest + MongoDB): izolace tenantů, jednorázovost licencí včetně souběhu, pozastavení/obnovení, 2FA a brute-force, historie a její integrita, hromadné operace, idempotence upomínek, šablony, QR a PDF.
- CI workflow pro GitHub Actions.
