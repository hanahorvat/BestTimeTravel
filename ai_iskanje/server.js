// 1. Strežnik iz vnešenega besedila in današnjega datuma (iz brskalnika) sestavi prompt.
// 2. Model LLM (OpenRouter) vrne iskalne parametre v obliki json -> razred IskalniFiltri.
// 3. Za vsako destinacijo:
//      vreme   -> vreme.js   (climate_data_parser.json, po potrebi zažene parser/parser.py)
//      leti    -> ponudbe.js (Travelpayouts, najcenejši povratni let za vsak mesec)
//      hoteli  -> ponudbe.js (LiteAPI, najcenejši hotel za 3 najobetavnejše mesece)
// 4. Algoritem združi oceno vremena in ceno ter izbere najboljši mesec.
//
// Datoteka .env:
//   OPENROUTER_API_KEY=...
//   TRAVELPAYOUTS_TOKEN=...
//   LITEAPI_KEY=...
//
// Zagon:
//         cd ~/BestTimeTravel/ai_iskanje
//.        node --env-file=.env server.js

const http = require("http");
const fs = require("fs");
const path = require("path");
const IskalniFiltri = require("./iskalniFiltri");
const { vremePoMesecih } = require("./vreme");
const { letiPoMesecih, najcenejsiHotel } = require("./ponudbe");

const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
const API_KLJUC = process.env.OPENROUTER_API_KEY;

const MESECI = ["januar", "februar", "marec", "april", "maj", "junij",
                "julij", "avgust", "september", "oktober", "november", "december"];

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
async function vprasajModel(sporocila) {
  if (!API_KLJUC) throw new Error("Manjka OPENROUTER_API_KEY v datoteki .env");
 
  const odgovor = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + API_KLJUC,
      "Content-Type": "application/json",
      "X-Title": "BestTimeTravel",
    },
    body: JSON.stringify({
      model: MODEL,
      messages: sporocila,
      temperature: 0.2, // manj naključni odgovori
      response_format: { type: "json_object" }, //da vrne json
    }),
  });
 
  const podatki = await odgovor.json();
  if (!odgovor.ok) {
    throw new Error(podatki.error?.message || "Napaka OpenRouter (HTTP " + odgovor.status + ")");
  }
  const besedilo = podatki.choices?.[0]?.message?.content;
  if (!besedilo) throw new Error("Model ni vrnil odgovora.");
  return besedilo;
}


//------------------------------------iskanje najboljšega termina

// 12 mesecev od tega meseca naprej, npr. [{ kljuc: "2026-11", mesec: 11 }, { kljuc: "2026-12", mesec: 12 }, ...]
function naslednjihDvanajst() {
  const danes = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(danes.getFullYear(), danes.getMonth() + i, 1);
    return { kljuc: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, mesec: d.getMonth() + 1 };
  });
}

function dodajDni(datum, dni) {
  const d = new Date(datum + "T12:00:00");
  d.setDate(d.getDate() + dni);
  return d.toISOString().slice(0, 10);
}

// Točke 0-100: utež * ocena vremena + (1 - utež) * cenovne točke (najcenejši mesec = 100)
function tockuj(vrstice, utezVreme, cena) {
  const najnizja = Math.min(...vrstice.map(cena));
  for (const v of vrstice) {
    const cenovneTocke = (100 * najnizja) / cena(v);
    const vremenskeTocke = v.vremeOcena ?? 50;
    v.tocke = Math.round(utezVreme * vremenskeTocke + (1 - utezVreme) * cenovneTocke);
  }
}

async function analizirajDestinacijo(dest, filtri) {
  const opozorila = [];

  // 1. vreme po mesecih (parser)
  const vreme = await vremePoMesecih(dest);
  if (!vreme) opozorila.push(`Parser za ${dest.ime} ni našel podnebnih podatkov (stran "${dest.wiki}" na Wikipediji).`);

  // 2. cene letov po mesecih (Travelpayouts)
  let leti = {};
  try {
    leti = await letiPoMesecih(filtri.odhod, dest.iata, filtri.noci);
    if (!Object.keys(leti).length) opozorila.push(`Ni podatkov o letih ${filtri.odhod} → ${dest.iata}. Poskusi drugo odhodno letališče (npr. ZAG, VCE, VIE).`);
  } catch (napaka) {
    opozorila.push(napaka.message);
  }

  // 3. vrstica za vsak mesec (samo meseci, ki jih želi uporabnik)
  const vrstice = naslednjihDvanajst()
    .filter(({ mesec }) => !filtri.meseci.length || filtri.meseci.includes(mesec))
    .map(({ kljuc, mesec }) => ({
      kljuc,
      mesec: MESECI[mesec - 1],
      ...(vreme ? vreme[mesec - 1] : { temp: null, dezevniDnevi: null, vremeOcena: null }),
      let: leti[kljuc] || null,
      hotel: null,
      skupaj: null,
      tocke: null,
    }));

  // opozorilo, če so leti le za druge mesece (Travelpayouts ima cene predvsem za bližnje mesece)
  const meseciZLeti = Object.keys(leti).sort();
  if (meseciZLeti.length && !vrstice.some((v) => v.let)) {
    opozorila.push(`Travelpayouts nima shranjenih cen letov ${filtri.odhod} → ${dest.iata} za izbrane mesece. ` +
      `Cene so na voljo za: ${meseciZLeti.map((k) => MESECI[Number(k.slice(5)) - 1] + " " + k.slice(0, 4)).join(", ")}.`);
  }

  // 4. kandidati: mesec z letom in vremenom po željah; 3 najboljši dobijo še ceno hotela
  let kandidati = vrstice.filter((v) => v.let && filtri.ustrezaVremenu(v));
  if (!kandidati.length) kandidati = vrstice.filter((v) => v.let);
  if (kandidati.length) {
    tockuj(kandidati, filtri.utezVreme, (v) => v.let.cena * filtri.osebe);
    kandidati = kandidati.sort((a, b) => b.tocke - a.tocke).slice(0, 3);
    for (const v of vrstice) if (!kandidati.includes(v)) v.tocke = null; // točke samo za 3 kandidate

    for (const v of kandidati) {
      const jutri = dodajDni(new Date().toISOString().slice(0, 10), 1);
      // datum prihoda: dan leta, sicer 15. v mesecu; nikoli v preteklosti
      const prihod = [v.let.odhod, `${v.kljuc}-15`, jutri].find((d) => d && d >= jutri);
      const odhod = v.let.povratek && v.let.povratek > prihod ? v.let.povratek : dodajDni(prihod, filtri.noci);
      try {
        v.hotel = await najcenejsiHotel(dest.mesto, dest.drzavaKoda, prihod, odhod, filtri.osebe);
      } catch (napaka) {
        if (!opozorila.includes(napaka.message)) opozorila.push(napaka.message);
      }
      v.skupaj = v.let.cena * filtri.osebe + (v.hotel ? v.hotel.cena : 0);
      v.nadProracunom = filtri.maxCena !== null && v.skupaj > filtri.maxCena;
    }
    // končne točke s skupno ceno (let + hotel)
    tockuj(kandidati, filtri.utezVreme, (v) => v.skupaj);
  }

  // 5. priporočilo: kandidat z največ točkami (najprej tisti v okviru proračuna)
  const najboljsi = [...kandidati].sort((a, b) => (a.nadProracunom - b.nadProracunom) || (b.tocke - a.tocke))[0] || null;
  const cenaLetov = vrstice.filter((v) => v.let).map((v) => v.let.cena * filtri.osebe);
  const prihranek = najboljsi ? Math.max(...cenaLetov) - najboljsi.let.cena * filtri.osebe : null;

  return {
    destinacija: dest,
    vrstice,
    priporocilo: najboljsi ? { kljuc: najboljsi.kljuc, prihranekPriLetu: prihranek } : null,
    opozorila,
  };
}

async function isci(vnosUporabnika, danes) {
  const sporocila = sestaviPrompt(vnosUporabnika, danes);
  const besedilo = await vprasajModel(sporocila);
  const filtri = IskalniFiltri.izOdgovora(besedilo);   // JSON -> objekt razreda
  if (!filtri.destinacije.length) throw new Error("AI ni določil nobene destinacije. Poskusi bolj natančno.");

  const rezultati = [];
  for (const dest of filtri.destinacije) {
    rezultati.push(await analizirajDestinacijo(dest, filtri));
  }
  return { prompt: sporocila[1].content, odgovorModela: besedilo, filtri, rezultati };
}

//------------------------------------spletni strežnik
const streznik = http.createServer(async (zahteva, odgovor) => {
  if (zahteva.method === "GET" && zahteva.url === "/") {
    odgovor.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    odgovor.end(fs.readFileSync(path.join(__dirname, "index.html")));
    return;
  }
 
  if (zahteva.method === "POST" && zahteva.url === "/api/iskanje") {
    let telo = "";
    for await (const kos of zahteva) telo += kos;
    try {
      const { vnos, danes } = JSON.parse(telo);
      if (!vnos || !vnos.trim()) throw new Error("Vpiši, kam bi rad potoval.");
      const rezultat = await isci(vnos.trim().slice(0, 500), danes);
      odgovor.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      odgovor.end(JSON.stringify(rezultat));
    } catch (napaka) {
      odgovor.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      odgovor.end(JSON.stringify({ napaka: napaka.message }));
    }
    return;
  }
 
  odgovor.writeHead(404);
  odgovor.end("Ni najdeno");
});
 
streznik.listen(5002, () => console.log("Strežnik teče na http://localhost:5002"));