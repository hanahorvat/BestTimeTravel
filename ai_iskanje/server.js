// 1. Strežnik iz vnešenega besedila, današnjega datuma (iz brskalnika) in seznama regij iz podatkov sestavi prompt.
// 2. Model LLM (OpenRouter) vrne iskalne filtre v obliki json.
// 3. json serializira v razred IskalniFiltri.
// 4. S filtri preišče ponudbe iz data/*.xml in vrne rezultate.
//
// Zagon:
//         cd ~/BestTimeTravel/ai_iskanje
//.        node --env-file=.env server.js

const http = require("http");
const fs = require("fs");
const path = require("path");
const IskalniFiltri = require("./iskalniFiltri");
 
const API_URL = "https://openrouter.ai/api/v1/chat/completions";
const MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";
const API_KLJUC = process.env.OPENROUTER_API_KEY;
const MAPA_PODATKOV = path.join(__dirname, "..", "data");

// Iz XML-ja preberemo vse elemente <oznaka ...>...</oznaka> kot objekte
function preberiXml(datoteka, oznaka) {
  const xml = fs.readFileSync(path.join(MAPA_PODATKOV, datoteka), "utf8");
  const bloki = [...xml.matchAll(new RegExp(`<${oznaka}(\\s[^>]*)?>([\\s\\S]*?)</${oznaka}>`, "g"))];
  return bloki.map(([, atributi, vsebina]) => {
    const objekt = {};
    for (const [, ime, vrednost] of (atributi || "").matchAll(/(\w+)="([^"]*)"/g)) objekt[ime] = vrednost;
    for (const [, ime, vrednost] of vsebina.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) objekt[ime] = vrednost;
    return objekt;
  });
}

function naloziPonudbe() {
  const destinacije = preberiXml("destinacije.xml", "destinacija");
  const vremena = preberiXml("vremenski_profili.xml", "vremenskiProfil");
  const ponudbe = preberiXml("ponudbe.xml", "ponudba");
 
  return ponudbe.map((p) => {
    const dest = destinacije.find((d) => d.id === p.destinacijaId);
    const vreme = vremena.find((v) => v.destinacijaId === p.destinacijaId);
    return {
      id: p.id,
      destinacija: dest.naziv,
      drzava: dest.drzava,
      regija: dest.regija,
      datumOdhoda: p.datumOdhoda,
      noci: Number(p.steviloNoci),
      cenaLeta: Number(p.cenaLetaEur),
      cenaHotela: Number(p.cenaHotelaEur),
      skupnaCena: Number(p.cenaLetaEur) + Number(p.cenaHotelaEur),
      temp: Number(vreme.povprecnaTemp),
      vremeOcena: Number(vreme.vremeOcena),
      opozorilo: vreme.opozorilo || null,
    };
  });
}

function sestaviPrompt(vnosUporabnika, danes, regije) {
  const sistemskoNavodilo = `Si pomočnik aplikacije BestTimeTravel, ki iz želja uporabnika ustvari iskalne filtre za počitniške ponudbe.
Vrni SAMO en JSON objekt, brez dodatnega besedila, s točno temi polji:
{
  "meseci": seznam številk mesecev odhoda (1 = januar ... 12 = december), [] če mesec ni pomemben,
  "maxCena": največja skupna cena leta in hotela v EUR (število) ali null,
  "minTemp": najnižja povprečna temperatura v °C (število) ali null,
  "minVremeOcena": najnižja ocena vremena od 0 do 100 (število) ali null,
  "regije": seznam regij SAMO iz dovoljenega seznama, [] če regija ni pomembna,
  "brezOpozoril": true, če se uporabnik želi izogniti slabemu vremenu (nevihte, monsun), sicer false,
  "maxNoci": največje število noči (število) ali null,
  "razvrsti": "cena" ali "vreme" glede na to, kaj je uporabniku pomembnejše,
  "povzetek": kratek povzetek v slovenščini, kako si razumel želje
}
Pravila:
- Dovoljene regije: ${regije.join(", ")}.
- "toplo" pomeni vsaj 24 °C, "zelo toplo" vsaj 28 °C; "lepo vreme" pomeni minVremeOcena 80.
- Relativne izraze (npr. "naslednji mesec", "to poletje") pretvori glede na današnji datum.
- Če uporabnik česa ne omeni, uporabi null ali [].`;
 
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


async function isci(vnosUporabnika, danes) {
  const ponudbe = naloziPonudbe();
  const regije = [...new Set(ponudbe.map((p) => p.regija))];
 
  const sporocila = sestaviPrompt(vnosUporabnika, danes, regije);
  const besedilo = await vprasajModel(sporocila);
  const filtri = IskalniFiltri.izOdgovora(besedilo);   // JSON -> objekt razreda
 
  const rezultati = ponudbe
    .filter((p) => filtri.ustreza(p))
    .sort((a, b) => filtri.razvrsti === "vreme"
      ? b.vremeOcena - a.vremeOcena
      : a.skupnaCena - b.skupnaCena);
 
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