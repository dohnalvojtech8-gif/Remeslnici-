# Záznam změn

Formát vychází z [Keep a Changelog](https://keepachangelog.com/cs/1.1.0/), verze dle [SemVer](https://semver.org/lang/cs/).

## [0.8.0] – 2026-12-16 · Supabase

### Změněno
- **Databáze je Supabase (PostgreSQL)** místo MongoDB. Nová datová vrstva `server/src/lib/docstore.ts`: každá kolekce je tabulka ve schématu `DB_SCHEMA` (výchozí `app`) se sloupcem `doc jsonb`, unikátní a částečné indexy jsou výrazové indexy Postgresu. Konfigurace `DATABASE_URL` + `DB_SCHEMA` (místo `MONGO_URL`/`MONGO_DB`).
- Všechny tabulky mají zapnuté Row Level Security bez politik – veřejné Supabase API k nim nemá přístup; izolaci firem dál vynucuje `tenantScope()` na serveru.
- Úklid vypršených relací, aktivačních výzev a obnov hesla dělá plánovač (dříve TTL indexy).
- Hash historie předplatného se počítá z JSON se seřazenými klíči (nezávislé na pořadí klíčů v úložišti).
- Testy a CI běží proti PostgreSQL.

## [0.7.0] – 2026-12-16 · Integrace, servis a platby

### Přidáno
- **API klíče (3.12)**: Superadmin vydává firmám klíče pro účetní a mzdové systémy s rozsahem (stavby, docházka, faktury, výdaje) a platností. Klíč se zobrazí jen jednou, ukládá se jen jeho HMAC otisk. Klíč lze kdykoli zneplatnit, vše se zapisuje do auditu. Integrační API `/api/v1/integration/*` je jen pro čtení, vrací pouze data firmy, které klíč patří, respektuje vypnuté moduly a stránkuje.
- **Servisní odstávky**: plánování s e-mailem všem aktivním firmám, banner ve firemním prostředí i v zaměstnanecké aplikaci 7 dní předem. V režimu „jen čtení“ server během odstávky odmítá změny (503). Aplikace záznamy podrží v telefonu a odešle po skončení. Podpora funguje i během odstávky.
- **Historie verzí a nasazení**: každé spuštění nové verze (verze + commit) se zapíše; Superadmin vidí aktuální verzi, historii nasazení a změny z CHANGELOGu.
- **Řízené smazání po retenci (3.2)**: po uplynutí `RETENTION_DAYS` od ukončení plánovač smaže provozní data firmy, soubory v úložišti, přihlášení, e-mailový log a API klíče a anonymizuje kontaktní údaje. Předplatné, platby a audit zůstávají (účetní záznamy). Smazanou firmu nelze obnovit ze zálohy omylem. Ruční spuštění v Superadminu → Servis.
- **Vyčtení účtenky (sekce 9)**: po vyfocení účtenky se částka, datum, DPH, obchod, kategorie a popis vyplní samy (Claude, jen s `ANTHROPIC_API_KEY`). Hodnoty se na serveru vždy ověří a zaměstnanec je před odesláním zkontroluje. Bez klíče nebo bez signálu se vyplňuje ručně.
- **Účetní exporty**: elektronická faktura ISDOC 6.0.2 u každé vystavené faktury a hromadný XML export vydaných faktur za období pro účetnictví POHODA.
- **Platební brána jako oddělený adaptér**: rozhraní `PaymentProvider` (příprava platby, ověření notifikace) a registr poskytovatelů. Výchozí poskytovatel je bankovní převod s QR platbou (SPAYD) a jedinečným variabilním symbolem. Notifikace brány přicházejí na `/api/v1/payments/webhook/:poskytovatel` (ověření podpisu v adaptéru, idempotentní).
- **GoPay**: platba předplatného kartou nebo bankovním tlačítkem přes bránu GoPay (sandbox i ostrý provoz). Notifikace se ověřují dotazem na GoPay včetně kontroly obchodníka a částky.
- **Automatická obnova předplatného**: X dní před koncem (`RENEWAL_LEAD_DAYS`, výchozí 14) se u předplatných s automatickou obnovou vystaví platba za další období a firma dostane e-mail. Po úhradě (ručně nebo notifikací brány) se předplatné samo prodlouží. Firma vidí předplatné, platby a QR platbu v sekci **Předplatné**.
- **Test aktualizací (QA 15)**: automatický test opakovaného zakládání indexů, doplnění chybějících indexů, starších dat bez nových polí a přihlášení firmy po aktualizaci.

### Opraveno
- Výběr ve filtrech faktur se na širokém displeji roztahoval do výšky.

## [0.6.0] – 2026-12-16 · Etapa 6 – Rozšířené funkce

### Přidáno
- **Firemní přehled (sekce 6.2)**: widgety Stavby, Lidé v práci, Úkoly, Termíny staveb, Ke schválení, Výdaje, Spotřeba materiálu, Tržby a Upozornění. Pořadí, velikost a viditelnost podle nastavení firmy; každý widget se počítá jen s oprávněním uživatele a v rozsahu jeho staveb.
- **Live podpora**: firma zakládá požadavky (typ, naléhavost), píše zprávy a přikládá soubory. Superadmin má frontu všech firem (filtry, nepřečtené, priorita, přiřazení), odpovědi a interní poznámky, které zákazník nevidí. Nové zprávy se zobrazují živě (Server-Sent Events). Čtení konverzace a příloh se zapisuje do auditu.
- **Funkční přepínače (3.7)**: u každého modulu globální zapnutí a vypnutí, omezení na tarify, výjimky pro konkrétní firmy a postupné nasazení (stabilní procento firem). Vypnutý modul blokuje i přímé API (`MODULE_DISABLED`).
- **Technický monitoring (3.11)**: dostupnost API a databáze, chybovost, průměrná odezva a 95. percentil, graf požadavků po minutách, chyby podle firem, zátěž a paměť serveru, neodeslané e-maily, neúspěšná přihlášení, úložiště, offline synchronizace, systémové události a historie výpadků. Limity výstrah lze nastavit; výstraha jde e-mailem nejvýše jednou za hodinu.
- **Zálohy (QA 13)**: denní šifrovaná záloha celé databáze (AES-256-GCM, uchovává se posledních 14). Ověření skutečnou obnovou do dočasné databáze s porovnáním počtů. Obnova dat jedné firmy s potvrzením ID (jen superadmin), ostatní firmy zůstanou beze změny.
- **Nabídky partnerů (sekce 14)**: správa v Superadminu (ceny, akce, platnost, lokalita, placená spolupráce). Firmy je vidí jen v dobrovolné záložce „Produkty a nabídky“, s označením „Komerční sdělení“ a filtry kategorie / v okolí / akce. Prokliky se počítají anonymně. Nabídky se nikdy neobjevují na přehledu, ve vyskakovacích oknech ani v upozorněních.
- **Automatizace**: upozornění na blížící se termín stavby, dlouho neschválené záznamy, nízký stav skladu, faktury po splatnosti, zapomenutý odchod a týdenní souhrn. Pravidla lze zapnout, vypnout a nastavit; každé upozornění proběhne jen jednou (idempotence).

### Změněno
- Do latence a chybovosti v monitoringu se nezapočítávají dlouhé SSE streamy.

## [0.5.0] – 2026-12-16 · Etapa 5 – Finance

### Přidáno
- **Faktury** (modul Faktury): koncept → vystavení s číslem z nepřerušené řady firmy (atomické počítadlo, např. FV20260001) → částečné i plné úhrady → uhrazeno; storno jen bez plateb s důvodem; vystavenou fakturu nelze měnit. DPH po sazbách 21/12/0 % počítá server, podpora neplátce DPH. PDF faktury s QR Platbou, export CSV, historie každé faktury.
- **Fakturační údaje firmy**: číslo účtu, IBAN, plátce DPH, splatnost, předpona řady, poznámka; dodavatel se při vystavení zafixuje na faktuře.
- **Finanční přehled** (modul Finance): tržby bez DPH, přijaté platby, náklady (práce, materiál, výdaje), zisk a marže, pohledávky a faktury po splatnosti, graf a tabulka po měsících, výdaje podle kategorií. Filtry: období, stavba, stavbyvedoucí, zaměstnanec, kategorie výdajů, dodavatel.
- **Nákladovost staveb**: práce (docházka × nákladová sazba), materiál (spotřeba − vrácení × cena), schválené výdaje, tržby, zisk, marže, čerpání rozpočtu; detail stavby s prací po lidech, plánem vs. skutečností materiálu a fakturami; režie bez stavby zvlášť.
- **Nákladové sazby zaměstnanců** (Kč/h) a výchozí sazba – vidí a mění jen oprávnění financí, nejsou součástí profilu zaměstnance.
- **Statistiky**: výkonnost zaměstnanců – odpracované hodiny, dny, přesčasy, stavby, zápisy, materiál, výdaje; náklad práce jen s oprávněním financí.
- **Exporty CSV, Excel (.xlsx) a PDF** pro finanční přehled, nákladovost staveb a statistiky zaměstnanců (ochrana proti vzorcům v CSV i Excelu), každý export se zapisuje do auditu.

### Opraveno
- CSV export přidával apostrof před záporná čísla.

## [0.4.1] – 2026-12-16 · Zaměstnanecká aplikace (PWA)

### Přidáno
- **Zaměstnanecká aplikace** na adrese `/app` (instalovatelná na plochu telefonu – manifest, ikony, service worker): spodní navigace Dnes / Stavby / Zapsat / Moje zápisy / Profil, velká tlačítka.
- **Dnes**: píchačka (příchod, přestávka, odchod), dnešní stavba s navigací, rychlé zápisy, moje úkoly.
- **Stavby**: přiřazené stavby, detail s adresou, navigací, popisem, potřebným materiálem, úkoly a focením.
- **Zapsat**: hlasový zápis, pracovní zápis, spotřeba / vrácení materiálu, účtenka s fotkou.
- **Moje zápisy**: docházka po měsících, pracovní zápisy, výdaje a jejich stav, žádosti o volno.
- **Práce bez signálu**: zápisy (včetně fotek účtenek) se uloží v telefonu (IndexedDB) a odešlou se samy v původním pořadí a s původním časem; server je díky `clientId` nezapíše dvakrát. Aplikace se otevře i offline s posledními známými daty. Po odhlášení se uložená data z telefonu smažou.
- API `GET /company/schedule/mine` (můj plán) a idempotentní přestávka / odchod (`clientId`, `at`).

### Opraveno
- Superadmin rozhraní omylem obsahovalo trasy firemních stránek.

## [0.4.0] – 2026-12-16 · Etapa 4 – Provoz stavby

### Přidáno
- **Docházka** (modul Docházka): příchod, přestávka, odchod; poloha jen s modulem GPS a se souhlasem; offline zápis s původním časem a ochranou proti duplicitě (`clientId`). Ruční zápis a oprava jen s důvodem a historií změn; hromadné schválení / zamítnutí (vlastní záznamy smí schválit jen majitel); souhrn odpracovaných hodin a přesčasů nad nastavenou délku dne; export CSV (Excel, ochrana proti vzorcům).
- **Materiál** (modul Materiál): katalog, pohyby nákup / dodání na stavbu / spotřeba / vrácení / odpis / převod, stav skladu a bilance na stavbě, oprava a storno s důvodem, export CSV; ochrana proti dvojímu zápisu i na úrovni databáze (QA bod 7).
- **Výdaje a účtenky**: koncept → ke schválení → schváleno / zamítnuto / vráceno k doplnění → proplaceno; foto účtenky z mobilu, limity schvalování podle role (stavbyvedoucí 20 000 Kč, vedoucí 5 000 Kč, majitel bez limitu), nikdo neschvaluje vlastní výdaj; export CSV.
- **Pracovní zápisy na stavbě** (záložka Zápisy) včetně fotek a schválení.
- **Hlasové zápisy**: diktování v prohlížeči (čeština), záznam zvuku, návrh hodin / materiálu / poznámky. S klíčem `ANTHROPIC_API_KEY` návrh připraví Claude, jinak pravidlový parser. Nic se neuloží bez potvrzení zaměstnancem.
- Upozornění při odeslání, schválení a vrácení výdajů a docházky.

## [0.3.0] – 2026-12-16 · Etapa 3 – Stavby a plánování

### Přidáno
- **Stavby**: zákazník, adresa, GPS (modul GPS, „Moje poloha“, odkaz na mapu a navigaci), zahájení a termín, rozpočet, popis, podmínky, požadavky zákazníka, potřebný materiál, stavbyvedoucí; limit otevřených staveb dle tarifu.
- **Barevné stavy termínu** (neutrální / blíží se – oranžová / po termínu – červená / dokončeno – zelená); termín stavbu nikdy neuzavře, uzavírá ji ručně jen vedení firmy nebo její stavbyvedoucí; znovuotevření.
- **Detail stavby** se záložkami Přehled, Tým, Úkoly, Fotky, Dokumenty, Historie (z auditního protokolu).
- **Přiřazení zaměstnanců** na období s kontrolou kolizí (jiná stavba, nepřítomnost) – kolizi je nutné vědomě potvrdit a v plánu zůstane zvýrazněná.
- **Rozsah viditelnosti**: zaměstnanec, vedoucí a stavbyvedoucí vidí jen stavby, na které jsou přiřazeni nebo které vedou (QA bod 6), včetně souborů, úkolů a historie; přímý API požadavek na cizí stavbu vrací 404.
- **Úkoly** s řešitelem, termínem a prioritou; řešitel smí měnit jen stav svého úkolu.
- **Plánování** (modul Plánování): denní, týdenní a měsíční pohled, zaměstnanci × dny, vytížení a volná kapacita, seznam kolizí, přesun přetažením (jiný den / jiný zaměstnanec) a úprava přiřazení.
- **Nepřítomnosti**: plánovač zapisuje schválené, zaměstnanec podává žádost, schválení / zamítnutí s upozorněním.
- **Upozornění** v aplikaci (a e-mailem, pokud má uživatel účet) při přiřazení, změně plánu, odebrání, změně termínu, novém úkolu a žádostech o volno; panel upozornění v horní liště.
- **Soubory**: objektové úložiště (lokální disk nebo S3 kompatibilní – AWS S3, R2, MinIO) s klíči prefixovanými tenantId, kontrola typu podle obsahu souboru, limit velikosti a limit úložiště tarifu, přístup odvozený od přístupu ke stavbě; fotky ze stavby může přidat každý přiřazený, dokumenty spravuje oprávnění „Dokumenty – správa“.

### Změněno
- Seznam uživatelů firmy (`/company/users`) vyžaduje oprávnění k zaměstnancům.

## [0.2.0] – 2026-12-16 · Etapa 2 – Firemní systém

### Přidáno
- **Zaměstnanci**: založení i bez účtu, kontaktní údaje, pozice, nástup, fotka, deaktivace (ukončí přihlášení), limit licencovaných zaměstnanců z předplatného.
- **Pozvánky**: e-mailem (7 dní) nebo kódem s QR (72 h), jednorázové, odvolatelné; přijetí nastaví e-mail a heslo.
- **Role a oprávnění**: výchozí role Majitel, Administrátor, Stavbyvedoucí, Vedoucí pracovník, Zaměstnanec; vlastní role; matice oprávnění „zdroj × akce“; rozsah staveb (všechny / přiřazené); vše ověřováno na serveru.
- **Moduly a funkční přepínače**: oprávnění k vypnutému modulu neplatí ani pro přímý API požadavek (403 MODULE_DISABLED).
- **Nastavení firmy**: pořadí a skrytí položek menu, úvodní obrazovka, widgety přehledu, matice rolí.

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
- Testy (Vitest): izolace tenantů, jednorázovost licencí včetně souběhu, pozastavení/obnovení, 2FA a brute-force, historie a její integrita, hromadné operace, idempotence upomínek, šablony, QR a PDF.
- CI workflow pro GitHub Actions.
