# BestTimeTravel

**Best Time Travel** popotnikom poišče optimalno časovno okno za potovanje na izbrano destinacijo. Sistem združuje analizo vremenskih pogojev in celotnih stroškov (let + namestitev) ter poišče t. i. **ramensko sezono** (*shoulder season*), ko je vreme še odlično, cene pa so občutno nižje kot v vrhuncu sezone.

Uporabnik v naravnem jeziku opiše, kaj si želi (npr. *»toplo morje, junij ali september, do 700 € za dva«*), AI iz opisa sestavi iskalne filtre, aplikacija pa za predlagane destinacije združi podnebne podatke (Wikipedija), cene letov (Travelpayouts) in hotelov (LiteAPI) ter priporoči najboljše mesece.

---

## Arhitektura

```text
                    ┌──────────────────────────────┐
   brskalnik  ───►  │  ai_iskanje/server.js :5002  │  ── HTTPS ──►  OpenRouter (LLM)
   (index.html)     │  spletna aplikacija (Node)   │  ── HTTPS ──►  Travelpayouts, LiteAPI
       ▲            └──┬──────────┬─────────────┬──┘
       │ SSE           │ gRPC     │ poimenovana │ RabbitMQ
       │               ▼          │ cev         ▼
       │   parser/vreme_streznik.py│      exchange "btt.dogodki"
       │   (Python, :50051)        ▼             │
       │   └─ parser.py ─► Wikipedija  cevi/statistika.js    ▼
       │                                  dogodki/cenovni_nadzornik.js
       └──────────── obvestila o cenah ◄──────────┘
```

| Komponenta | Jezik | Komunikacija | Opis |
|---|---|---|---|
| `ai_iskanje/` | Node.js | HTTP, SSE | spletna aplikacija z AI iskanjem, analizo, spremljanji in statistiko |
| `parser/` | Python | gRPC (`:50051`) | razčlenjevalnik podnebnih tabel z Wikipedije in vremenska gRPC storitev |
| `cevi/` | Node.js | poimenovana cev | statistični proces (beleži iskanja in priporočila) |
| `dogodki/` | Node.js | RabbitMQ | dogodkovno vodilo in cenovni nadzornik |
| `odprti_podatki/` | Node.js | HTTP (`:5001`) | prikaz odprtih podatkov SURS (PC-Axis) o turizmu v Sloveniji |
| `app.py` | Python | – | prva naloga: filtriranje ponudb iz XML datotek |

---

## Struktura projekta

```text
.
├── ai_iskanje/              # glavna spletna aplikacija
│   ├── server.js            #   HTTP strežnik, AI iskanje, SSE, API poti
│   ├── analiza.js           #   sprotna analiza destinacij (vreme + cene)
│   ├── iskalniFiltri.js     #   razreda IskalniFiltri in Destinacija
│   ├── ponudbe.js           #   Travelpayouts (leti) in LiteAPI (hoteli)
│   ├── vreme.js             #   gRPC odjemalec do Python strežnika
│   ├── cev.js               #   odjemalec poimenovane cevi
│   ├── index.html           #   uporabniški vmesnik
│   └── .env                 #   API ključi (ni v repozitoriju)
├── parser/                  # parser + gRPC strežnik (glej parser/README.md)
│   ├── parser.py
│   ├── vreme.proto
│   ├── vreme_streznik.py
│   ├── vreme_pb2.py, vreme_pb2_grpc.py
│   └── requirements.txt
├── cevi/
│   ├── pot.js               #   pot cevi (Windows / macOS / Linux)
│   └── statistika.js        #   statistični proces
├── dogodki/
│   ├── vodilo.js            #   razred Vodilo (RabbitMQ)
│   └── cenovni_nadzornik.js #   mikrostoritev za spremljanje cen
├── odprti_podatki/
│   ├── server.js            #   prenos in razčlenjevanje PC-Axis
│   ├── index.html
│   └── 2164466S.px          #   rezervna kopija podatkov SURS
├── data/
│   ├── climate_data_parser.json
│   ├── statistika.json
│   ├── destinacije.xml, vremenski_profili.xml, ponudbe.xml
├── app.py
├── filtrirano.json, filtrirano.xml
├── package.json
└── README.md
```

---

## Funkcionalnosti

- **AI iskanje:** opis v naravnem jeziku → LLM (OpenRouter, brezplačni modeli) vrne JSON, ki se pretvori v objekt `IskalniFiltri` in seznam predlaganih destinacij. Če glavni model ne odgovori v 45 s, se uporabi rezervni `openrouter/free`.
- **Sprotna analiza:** rezultati za vsako destinacijo prihajajo v brskalnik postopoma prek **Server-Sent Events** (`/api/analiza`).
- **Vreme (gRPC):** podnebni podatki po mesecih iz Python strežnika; lasten zavihek za pregled destinacij in najboljših mesecev ter osvežitev podatkov z Wikipedije (pretakanje napredka).
- **Spremljanja cen:** uporabnik doda destinacijo in ciljno ceno; cenovni nadzornik periodično preverja cene in obvesti uporabnika, ko se cena spremeni ali pade pod ciljno.
- **Statistika:** najpogostejša iskanja, destinacije in meseci, ki jih hrani ločen proces prek poimenovane cevi.
- **Odprti podatki:** prihodi in prenočitve turistov po občinah (SURS, format PC-Axis).

---

## Namestitev

Potrebno: **Node.js 20+**, **Python 3.10+**, **Docker** (za RabbitMQ).

```bash
git clone https://github.com/hanahorvat/BestTimeTravel.git
cd BestTimeTravel

# Node odvisnosti (@grpc/grpc-js, @grpc/proto-loader, amqplib)
npm install

# Python odvisnosti za parser in gRPC strežnik
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r parser/requirements.txt
```

### API ključi

V mapi `ai_iskanje/` ustvari datoteko `.env` (je v `.gitignore` in se ne objavlja):

```env
OPENROUTER_API_KEY=...
TRAVELPAYOUTS_TOKEN=...
LITEAPI_KEY=...
```

| Spremenljivka | Kje jo dobiš |
|---|---|
| `OPENROUTER_API_KEY` | [openrouter.ai](https://openrouter.ai) (uporabljajo se brezplačni modeli) |
| `TRAVELPAYOUTS_TOKEN` | [travelpayouts.com](https://www.travelpayouts.com) → API za Aviasales |
| `LITEAPI_KEY` | [liteapi.travel](https://www.liteapi.travel) (sandbox ključ) |

Neobvezno: `RABBITMQ_URL` (privzeto `amqp://localhost`) in `INTERVAL_PREVERJANJA_MS` (privzeto `60000`).

---

## Zagon

Vsako komponento zaženi v **svojem terminalu**, iz korenske mape projekta:

```bash
# 1. RabbitMQ (upravljalna stran: http://localhost:15672, guest / guest)
docker run -d --name rabbitmq -p 5672:5672 -p 15672:15672 rabbitmq:4-management

# 2. gRPC vremenski strežnik (Python)
source .venv/bin/activate
python parser/vreme_streznik.py

# 3. statistični proces (poimenovana cev)
node cevi/statistika.js

# 4. cenovni nadzornik
cd dogodki && node --env-file=../ai_iskanje/.env cenovni_nadzornik.js

# 5. spletna aplikacija
cd ai_iskanje && node --env-file=.env server.js
```

Aplikacija je dostopna na **http://localhost:5002**.

Komponente so med seboj šibko sklopljene: če gRPC strežnik, statistični proces ali RabbitMQ ne teče, aplikacija še vedno deluje, le ustrezni del je označen kot nedosegljiv (indikatorji storitev v glavi strani), povezava pa se samodejno obnovi, ko se storitev vrne.

### Odprti podatki (SURS)

```bash
node odprti_podatki/server.js
```

Stran je na **http://localhost:5001**. Podatki se prenesejo s pxweb.stat.si; če povezave ni, se uporabi lokalna kopija `2164466S.px`.

### Samostojni parser

```bash
python parser/parser.py                  # vse destinacije s seznama
python parser/parser.py Atene ATH Athens # ena destinacija: ime, IATA, stran na Wikipediji
```

Podrobnosti so v [`parser/README.md`](parser/README.md).

---

## Uporabljene tehnologije

| Področje | Tehnologija |
|---|---|
| Razčlenjevanje spletnih strani | Python, `requests`, `BeautifulSoup` |
| Odprti podatki | PC-Axis (SURS), lasten razčlenjevalnik v JS |
| Umetna inteligenca | OpenRouter API (brezplačni LLM modeli), strukturiran JSON odgovor |
| Zunanji API-ji | Travelpayouts / Aviasales (leti), LiteAPI (hoteli) |
| Oddaljeni klici | gRPC + Protocol Buffers (Python strežnik ↔ JS odjemalec) |
| Medprocesna komunikacija | poimenovane cevi (Node `net`) |
| Dogodkovno vodilo | RabbitMQ (`amqplib`, topic exchange) |
| Sprotni prenos v brskalnik | Server-Sent Events |
| Vmesnik | HTML, CSS, JavaScript, Chart.js, Material Symbols |

---

## gRPC storitev

Definicija je v `parser/vreme.proto` (paket `vreme`, storitev `VremenskaStoritev`):

| Klic | Vrsta | Opis |
|---|---|---|
| `PridobiVreme` | unary | podnebni podatki ene destinacije (po IATA kodi) |
| `SeznamDestinacij` | unary | vse destinacije, za katere obstajajo podatki |
| `NajboljsiMeseci` | unary | meseci z najboljšim vremenom za destinacijo |
| `OsveziDestinacije` | server streaming | ponovno razčleni Wikipedijo in sproti pošilja napredek |

Po spremembi `.proto` ponovno ustvari Python kodo:

```bash
cd parser
python -m grpc_tools.protoc -I. --python_out=. --grpc_python_out=. vreme.proto
```

---

## Poimenovana cev

Spletna aplikacija statističnemu procesu pošilja JSON sporočila (eno na vrstico):

| Smer | Sporočilo |
|---|---|
| aplikacija → statistika | `{ "tip": "iskanje", "podatki": {...} }` |
| aplikacija → statistika | `{ "tip": "priporocilo", "podatki": {...} }` |
| aplikacija → statistika | `{ "tip": "statistika", "id": 7 }` |
| statistika → aplikacija | `{ "tip": "statistika", "id": 7, "podatki": {...} }` |

Pot cevi: `\\.\pipe\btt-statistika` (Windows) oziroma `<tmp>/btt-statistika.sock` (macOS, Linux). Podatki se hranijo v `data/statistika.json`. Če proces ne teče, odjemalec sporočila hrani v vrsti in se poskuša znova povezati vsake 3 s.

---

## Dogodkovno vodilo (RabbitMQ)

Exchange `btt.dogodki` tipa **topic**:

| Dogodek | Objavi | Prejme |
|---|---|---|
| `spremljanje.dodano` | spletna aplikacija | cenovni nadzornik (vrsta `spremljanja`) |
| `spremljanje.posodobljeno` | spletna aplikacija | cenovni nadzornik |
| `spremljanje.odstranjeno` | spletna aplikacija | cenovni nadzornik |
| `cena.preverjena` | cenovni nadzornik | spletna aplikacija (vrsta `obvestila`) → brskalnik prek SSE |

Spremljanja se hranijo v `data/spremljanja.json`, zato ostanejo tudi po ponovnem zagonu.

---

## Prva naloga: XML podatkovni model (`app.py`)

V mapi `data/` so tri povezane XML datoteke (po 10 zapisov):

- **`destinacije.xml`**: kraji, države, IATA kode in regije; identifikator je atribut `id` (npr. `DEST01`).
- **`vremenski_profili.xml`**: vremenske razmere po mesecih (temperature, deževni dnevi, ocena 0–100), datum `<datumZajema>`, prazne značke `<opozorilo>`; povezava prek `destinacijaId`.
- **`ponudbe.xml`**: cene letov in hotelov v EUR, število nočitev, datum `<datumOdhoda>`, prazne `<opomba>`; povezava prek `destinacijaId`.

`app.py` (Python 3, brez zunanjih knjižnic) XML deserializira v objekte `Destinacija`, `VremenskiProfil` in `Ponudba`, jih poveže prek `destinacijaId`, filtrira po vnosu uporabnika (npr. ocena vremena ≥ 85, cena let + hotel ≤ 650 €, odhod po 2026-05-01), izpiše tabelo in rezultate shrani v `filtrirano.json` in `filtrirano.xml`.

```bash
python3 app.py
```

```text
ID      | Destinacija           | Datum odhoda | Ocena vremena | Cena let+hotel | Opomba
--------------------------------------------------------------------------------------------
PON02   | Algarve (Portugalska) | 2026-06-08   | 95/100        | 610.0 €        | /
PON03   | Kreta (Grcija)        | 2026-09-10   | 90/100        | 510.0 €        | Zajtrk vkljucen
PON06   | Krf (Grcija)          | 2026-05-20   | 86/100        | 400.0 €        | Last minute cena
```

---

## Avtorica

Hana Lia Horvat
