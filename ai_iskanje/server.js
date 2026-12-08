const http = require("http");
const fs = require("fs");
const path = require("path");
const IskalniFiltri = require("./iskalniFiltri");
const vreme = require("./vreme"); // gRPC odjemalec (Python)
const { analiziraj, vremeZaDestinacijo, letiZaRelacijo, najcenejsiHotel } = require("./analiza");
const cev = require("./cev"); // poimenovana cev do statističnega procesa
const crypto = require("crypto");
const { Vodilo } = require("../dogodki/vodilo"); // dogodkovno vodilo (RabbitMQ)

const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
// Rezerva: brezplačni usmerjevalnik OpenRouter izbere drug prost brezplačni model (vedno zastonj)
const REZERVNI_MODEL = "openrouter/free";
const API_KLJUC = process.env.OPENROUTER_API_KEY;
const CASOVNA_OMEJITEV_AI_MS = 45000; // največ 45 s na en klic modela

function sestaviPrompt(vnosUporabnika, danes) {
  const sistemskoNavodilo = `Si pomočnik aplikacije BestTimeTravel, ki popotniku poišče najboljši čas za potovanje (lepo vreme in nizka cena).
Iz želja uporabnika sestavi iskalne parametre. Vrni SAMO en JSON objekt, brez dodatnega besedila, s točno temi polji:
{
  "odhod": IATA koda odhodnega letališča (če uporabnik ne pove, "LJU"),
  "destinacije": seznam 1 do 3 destinacij v obliki
      [{ "ime": ime v slovenščini, "iata": IATA koda glavnega letališča, "mesto": ime mesta v angleščini,
         "drzavaKoda": dvočrkovna ISO koda države, "wiki": naslov strani mesta na angleški Wikipediji }],
  "meseci": seznam številk mesecev (1 = januar ... 12 = december), [] če mesec ni pomemben,
  "noci": število noči (če ni navedeno, 7),
  "osebe": število potnikov (če ni navedeno, 1),
  "maxCena": največji skupni znesek za let in hotel za vse potnike v EUR ali null,
  "minTemp": najnižja dnevna temperatura v °C ali null,
  "utezVreme": število od 0 do 1, kako pomembno je vreme v primerjavi s ceno,
  "povzetek": kratek povzetek v slovenščini, kako si razumel želje
}
Pravila:
- Če uporabnik ne navede kraja, predlagaj do 3 destinacije, ki najbolj ustrezajo njegovim željam.
- "toplo" pomeni minTemp 24, "zelo toplo" 28.
- utezVreme: 0.5 = enako pomembno, "čim ceneje" = 0.2, "vreme je najpomembnejše" = 0.8.
- Relativne izraze (npr. "naslednji mesec", "to poletje") pretvori glede na današnji datum.`;

  const uporabniskoSporocilo = `Današnji datum: ${danes}.
Želje uporabnika: "${vnosUporabnika}"`;

  return [
    { role: "system", content: sistemskoNavodilo },
    { role: "user", content: uporabniskoSporocilo },
  ];
}

//--------------------------------------klic modela

// En klic OpenRouter; vrne { ok, besedilo } ali { ok: false, napaka }
async function klicOpenRouter(model, sporocila, zahtevajJson) {
  let odgovor, podatki;
  try {
    odgovor = await fetch(API_URL, {
      method: "POST",
      signal: AbortSignal.timeout(CASOVNA_OMEJITEV_AI_MS), // ne čakamo v nedogled
      headers: {
        "Authorization": "Bearer " + API_KLJUC,
        "Content-Type": "application/json",
        "X-Title": "BestTimeTravel",
      },
      body: JSON.stringify({
        model,
        messages: sporocila,
        temperature: 0.2, // manj naključni odgovori
        ...(zahtevajJson ? { response_format: { type: "json_object" } } : {}), // da vrne json
      }),
    });
    // OpenRouter glave pošlje takoj, vsebino pa šele, ko model konča,
    // zato je branje vsebine tudi znotraj časovne omejitve (in try/catch)
    podatki = await odgovor.json();
  } catch (napaka) {
    if (napaka.name === "TimeoutError") {
      return { ok: false, napaka: `Model se ni odzval v ${CASOVNA_OMEJITEV_AI_MS / 1000} s (brezplačni model je verjetno preobremenjen).` };
    }
    return { ok: false, napaka: "OpenRouter ni dosegljiv ali je vrnil neveljaven odgovor: " + napaka.message };
  }

  if (!odgovor.ok || podatki.error) {
    // OpenRouter podrobnosti napake ponudnika pošlje v error.metadata
    const e = podatki.error || {};
    const ponudnik = e.metadata?.provider_name ? ` (${e.metadata.provider_name})` : "";
    const podrobnosti = e.metadata?.raw ? `: ${String(e.metadata.raw).slice(0, 200)}` : "";
    return { ok: false, napaka: `${e.message || "Napaka OpenRouter"}${ponudnik}, koda ${e.code || odgovor.status}${podrobnosti}` };
  }
  const besedilo = podatki.choices?.[0]?.message?.content;
  if (!besedilo) return { ok: false, napaka: "Model ni vrnil odgovora." };
  return { ok: true, besedilo };
}

// Brezplačni modeli so pogosto preobremenjeni: če Nemotron ne odgovori (ali vrne napako),
// poskusimo še z brezplačnim usmerjevalnikom openrouter/free, ki izbere drug prost model.
// Drugi poskus je brez response_format, ker ga nekateri modeli ne podpirajo (JSON zahteva prompt).
async function vprasajModel(sporocila) {
  if (!API_KLJUC) throw new Error("Manjka OPENROUTER_API_KEY v datoteki .env");

  const prvi = await klicOpenRouter(MODEL, sporocila, true);
  if (prvi.ok) return prvi.besedilo;
  console.log(`OpenRouter, ${MODEL}:`, prvi.napaka);

  const drugi = await klicOpenRouter(REZERVNI_MODEL, sporocila, false);
  if (drugi.ok) {
    console.log(`Odgovoril rezervni model (${REZERVNI_MODEL}).`);
    return drugi.besedilo;
  }
  console.log(`OpenRouter, ${REZERVNI_MODEL}:`, drugi.napaka);

  throw new Error(prvi.napaka + " Rezervni model: " + drugi.napaka + " Poskusi znova čez nekaj minut.");
}



//------------------------------------iskanje

async function isci(vnosUporabnika, danes) {
  const sporocila = sestaviPrompt(vnosUporabnika, danes);
  const besedilo = await vprasajModel(sporocila);
  const filtri = IskalniFiltri.izOdgovora(besedilo);   // JSON -> objekt razreda
  if (!filtri.destinacije.length) throw new Error("AI ni določil nobene destinacije. Poskusi bolj natančno.");

  // zapis iskanja -> statistični proces (poimenovana cev); če ne teče, počaka v čakalni vrsti
  cev.zapisi("iskanje", {
    cas: new Date().toISOString(),
    povzetek: filtri.povzetek,
    odhod: filtri.odhod,
    destinacije: filtri.destinacije.map((d) => ({ ime: d.ime, iata: d.iata, drzavaKoda: d.drzavaKoda })),
    meseci: filtri.meseci,
    noci: filtri.noci,
    osebe: filtri.osebe,
    maxCena: filtri.maxCena,
    minTemp: filtri.minTemp,
    utezVreme: filtri.utezVreme,
  });

  // vreme za vse destinacije prek gRPC (Python, parser.py)
  const vremeDestinacij = await Promise.all(filtri.destinacije.map((d) => vremeZaDestinacijo(d)));
  return { prompt: sporocila[1].content, odgovorModela: besedilo, filtri, vreme: vremeDestinacij };
}

// Iz filtrov sestavi zahtevek za analizo i-te destinacije
function zahtevekAnalize(filtri, i) {
  return {
    destinacija: filtri.destinacije[i],
    odhod: filtri.odhod,
    meseci: filtri.meseci,
    noci: filtri.noci,
    osebe: filtri.osebe,
    maxCena: filtri.maxCena ?? 0,
    minTemp: filtri.minTemp ?? 0,
    imaMinTemp: filtri.minTemp !== null,
    utezVreme: filtri.utezVreme,
  };
}

// Server-Sent Events: odgovor ostane odprt, vsako sporočilo pošljemo takoj
function zacniTok(odgovor) {
  odgovor.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  let koncano = false; // tok zaključimo samo enkrat
  const zakljuci = (besedilo) => { if (!koncano) { koncano = true; odgovor.end(besedilo); } };
  return {
    poslji: (podatki) => { if (!koncano) odgovor.write(`data: ${JSON.stringify(podatki)}\n\n`); },
    koncaj: () => zakljuci("event: konec\ndata: {}\n\n"),
    napaka: (besedilo) => zakljuci(`event: napaka\ndata: ${JSON.stringify({ napaka: besedilo })}\n\n`),
  };
}

// analiza destinacije -> brskalnik, sporočilo za sporočilom
async function posredujAnalizo(zahtevek, odgovor) {
  const tok = zacniTok(odgovor);
  let prekinjeno = false;
  odgovor.on("close", () => { prekinjeno = true; });
  const vrstice = new Map(); // zadnji podatki za vsak mesec (za zapis priporočila)
  try {
    for await (const sporocilo of analiziraj(zahtevek)) {
      if (prekinjeno) return;
      tok.poslji(sporocilo);
      if (sporocilo.vrsta === "mesec") vrstice.set(sporocilo.kljuc, sporocilo);
      if (sporocilo.vrsta === "priporocilo") zapisiPriporocilo(zahtevek, vrstice.get(sporocilo.kljuc), sporocilo);
    }
    tok.koncaj();
  } catch (napaka) {
    tok.napaka(napaka.message);
  }
}

// zapis priporočila -> statistični proces (poimenovana cev)
function zapisiPriporocilo(zahtevek, mesec, priporocilo) {
  if (!mesec) return;
  cev.zapisi("priporocilo", {
    cas: new Date().toISOString(),
    ime: zahtevek.destinacija.ime,
    iata: zahtevek.destinacija.iata,
    odhod: zahtevek.odhod,
    kljuc: mesec.kljuc,                       // npr. "2027-03"
    mesec: Number(mesec.kljuc.slice(5)),
    osebe: zahtevek.osebe,
    noci: zahtevek.noci,
    cenaLeta: mesec.let ? mesec.let.cena * zahtevek.osebe : null,
    cenaHotela: mesec.hotel ? mesec.hotel.cena : null,
    skupaj: mesec.skupaj,
    prihranek: priporocilo.prihranek,
    temp: mesec.vreme.imaPodatek ? mesec.vreme.temp : null,
    vremeOcena: mesec.vreme.imaPodatek ? mesec.vreme.vremeOcena : null,
    tocke: mesec.tocke,
  });
}

// gRPC tok OsveziDestinacije (Python) -> brskalnik
function posredujOsvezevanje(odgovor) {
  const tok = zacniTok(odgovor);
  const grpcTok = vreme.osveziDestinacije([], tok.poslji, tok.koncaj, tok.napaka);
  odgovor.on("close", () => grpcTok.cancel()); // brskalnik je zaprl povezavo
}

//------------------------------------dogodkovno vodilo (RabbitMQ)

const vodilo = new Vodilo("spletna aplikacija");
const spremljanja = new Map();  // trenutno stanje spremljanj, kot ga sestavimo iz dogodkov
const brskalniki = new Set();   // odprte SSE povezave (/api/obvestila)

// pošlje sporočilo vsem odprtim zavihkom brskalnika
function obvestiBrskalnike(sporocilo) {
  for (const odgovor of brskalniki) odgovor.write(`data: ${JSON.stringify(sporocilo)}\n\n`);
}

// prejemnik dogodkov iz vrste "obvestila": posodobi stanje in takoj obvesti brskalnike
async function obdelajObvestilo(kljuc, podatki) {
  if (kljuc === "spremljanje.dodano") {
    const s = spremljanja.get(podatki.id) || { ...podatki };
    s.stanje = "čaka na nadzornika";   // dogodek je prišel skozi vodilo
    spremljanja.set(podatki.id, s);
    obvestiBrskalnike({ tip: "spremljanje", spremljanje: s });

  } else if (kljuc === "spremljanje.posodobljeno") {
    const s = spremljanja.get(podatki.id);
    if (s) {
      s.ciljnaCena = podatki.ciljnaCena;
      obvestiBrskalnike({ tip: "spremljanje", spremljanje: s });
    }

  } else if (kljuc === "spremljanje.odstranjeno") {
    spremljanja.delete(podatki.id);
    obvestiBrskalnike({ tip: "odstranjeno", id: podatki.id });

  } else if (kljuc === "cena.preverjena") {
    // rezultat cenovnega nadzornika (ustvari spremljanje, če ga po ponovnem zagonu še ni)
    const s = { ...(spremljanja.get(podatki.id) || {}), ...podatki, stanje: "spremljano" };
    spremljanja.set(podatki.id, s);
    obvestiBrskalnike({ tip: "cena", spremljanje: s });
  }
}

// ob spremembi povezave z RabbitMQ obvestimo brskalnike
let zadnjeStanjeVodila = "";
setInterval(() => {
  const stanje = JSON.stringify(vodilo.stanje());
  if (stanje !== zadnjeStanjeVodila) {
    zadnjeStanjeVodila = stanje;
    obvestiBrskalnike({ tip: "vodilo", vodilo: vodilo.stanje() });
  }
}, 1000);

// občasni komentar ohranja SSE povezave odprte
setInterval(() => { for (const odgovor of brskalniki) odgovor.write(": ping\n\n"); }, 25000);

vodilo.naroci("obvestila", obdelajObvestilo, 10).then(() => vodilo.povezi());

async function preberiTelo(zahteva) {
  let telo = "";
  for await (const kos of zahteva) telo += kos;
  return JSON.parse(telo || "{}");
}

// klik "Spremljaj ceno" -> dogodek spremljanje.dodano
function dodajSpremljanje(p) {
  for (const polje of ["destinacija", "iata", "odhod", "kljuc"]) {
    if (typeof p[polje] !== "string" || !p[polje]) throw new Error("Manjka podatek: " + polje);
  }
  const spremljanje = {
    id: crypto.randomUUID(),
    destinacija: p.destinacija,
    iata: p.iata.toUpperCase(),
    odhod: p.odhod.toUpperCase(),
    kljuc: p.kljuc,                          // mesec, npr. "2027-03"
    noci: Number(p.noci) || 7,
    osebe: Number(p.osebe) || 1,
    zacetnaCena: Math.round(Number(p.cena)) || null,   // cena leta za vse osebe ob kliku
    ciljnaCena: Math.round(Number(p.ciljnaCena)) || null,
    dodano: new Date().toISOString(),
  };
  const poslano = vodilo.objavi("spremljanje.dodano", spremljanje);
  spremljanje.stanje = poslano ? "poslano na vodilo" : "čaka na RabbitMQ";
  spremljanja.set(spremljanje.id, spremljanje);
  obvestiBrskalnike({ tip: "spremljanje", spremljanje });
  return spremljanje;
}

function posljiJson(odgovor, status, podatki) {
  odgovor.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  odgovor.end(JSON.stringify(podatki));
}

//------------------------------------spletni strežnik
const streznik = http.createServer(async (zahteva, odgovor) => {
  const url = new URL(zahteva.url, "http://localhost");
  const p = url.searchParams;

  try {
    if (zahteva.method === "GET" && url.pathname === "/") {
      odgovor.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      odgovor.end(fs.readFileSync(path.join(__dirname, "index.html")));

    } else if (zahteva.method === "GET" && url.pathname.startsWith("/images/")) {
      // slike iz mape images/ (npr. /images/logo.jpg); basename prepreči branje drugih map
      const datoteka = path.join(__dirname, "..", "images", path.basename(url.pathname));
      if (!fs.existsSync(datoteka)) {
        odgovor.writeHead(404);
        odgovor.end("Ni najdeno");
        return;
      }
      const tipi = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".svg": "image/svg+xml" };
      odgovor.writeHead(200, { "Content-Type": tipi[path.extname(datoteka).toLowerCase()] || "application/octet-stream" });
      odgovor.end(fs.readFileSync(datoteka));

    } else if (zahteva.method === "POST" && url.pathname === "/api/iskanje") {
      let telo = "";
      for await (const kos of zahteva) telo += kos;
      const { vnos, danes } = JSON.parse(telo);
      if (!vnos || !vnos.trim()) throw new Error("Vpiši, kam bi rad potoval.");
      posljiJson(odgovor, 200, await isci(vnos.trim().slice(0, 500), danes));

    } else if (url.pathname === "/api/analiza") {
      // filtre ponovno preverimo z razredom IskalniFiltri
      const filtri = new IskalniFiltri(JSON.parse(p.get("filtri")));
      const i = Number(p.get("i"));
      if (!filtri.destinacije[i]) throw new Error("Ni destinacije " + i);
      posredujAnalizo(zahtevekAnalize(filtri, i), odgovor);

    } else if (url.pathname === "/api/leti") {
      const leti = await letiZaRelacijo(p.get("odhod").toUpperCase(), p.get("cilj"), Number(p.get("noci")));
      posljiJson(odgovor, 200, { leti });

    } else if (url.pathname === "/api/hotel") {
      const hotel = await najcenejsiHotel(p.get("mesto"), p.get("drzavaKoda"), p.get("prihod"), p.get("odhod"), Number(p.get("osebe")));
      posljiJson(odgovor, 200, hotel ? { najden: true, ...hotel } : { najden: false });

    //------------------------------ vremenska storitev (gRPC, Python)
    } else if (url.pathname === "/api/destinacije") {
      posljiJson(odgovor, 200, { destinacije: await vreme.seznamDestinacij() });

    } else if (url.pathname === "/api/vreme") {
      const d = { ime: p.get("ime"), iata: p.get("iata"), wiki: p.get("wiki") || p.get("ime") };
      const minTemp = p.get("minTemp") ? Number(p.get("minTemp")) : null;
      const [vse, najboljsi] = await Promise.all([
        vreme.pridobiVreme(d),
        vreme.najboljsiMeseci(d, minTemp, 3).catch(() => []),
      ]);
      posljiJson(odgovor, 200, { ...vse, najboljsi });

    } else if (url.pathname === "/api/osvezi") {
      posredujOsvezevanje(odgovor);

    //------------------------------ dogodkovno vodilo (RabbitMQ)
    } else if (zahteva.method === "POST" && url.pathname === "/api/spremljanje") {
      posljiJson(odgovor, 202, dodajSpremljanje(await preberiTelo(zahteva)));

    } else if (zahteva.method === "POST" && url.pathname === "/api/spremljanje/ciljna") {
      const { id, ciljnaCena } = await preberiTelo(zahteva);
      vodilo.objavi("spremljanje.posodobljeno", { id, ciljnaCena: Math.round(Number(ciljnaCena)) });
      posljiJson(odgovor, 202, { ok: true });

    } else if (zahteva.method === "POST" && url.pathname === "/api/spremljanje/odstrani") {
      const { id } = await preberiTelo(zahteva);
      vodilo.objavi("spremljanje.odstranjeno", { id });
      spremljanja.delete(id);
      obvestiBrskalnike({ tip: "odstranjeno", id });
      posljiJson(odgovor, 202, { ok: true });

    } else if (url.pathname === "/api/obvestila") {
      // stalna povezava (SSE): obvestila pridejo brez osveževanja strani
      odgovor.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
      odgovor.write(`data: ${JSON.stringify({ tip: "stanje", spremljanja: [...spremljanja.values()], vodilo: vodilo.stanje() })}\n\n`);
      brskalniki.add(odgovor);
      odgovor.on("close", () => brskalniki.delete(odgovor));

    //------------------------------ statistika (poimenovana cev)
    } else if (url.pathname === "/api/statistika") {
      try {
        const statistika = await cev.vprasaj("statistika");
        posljiJson(odgovor, 200, { naVoljo: true, ...statistika, ...cev.stanje() });
      } catch (napaka) {
        // proces ne teče: stran dobi običajen odgovor, ne napake
        posljiJson(odgovor, 200, { naVoljo: false, sporocilo: napaka.message, ...cev.stanje() });
      }

    } else {
      odgovor.writeHead(404);
      odgovor.end("Ni najdeno");
    }
  } catch (napaka) {
    if (!odgovor.headersSent) posljiJson(odgovor, 500, { napaka: napaka.message });
  }
});

streznik.listen(5002, () => console.log("Strežnik teče na http://localhost:5002"));