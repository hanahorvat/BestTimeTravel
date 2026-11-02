const http = require("http");
const fs = require("fs");
const path = require("path");

const PX_URL = "https://pxweb.stat.si/SiStatData/Resources/PX/Databases/Data/2164466S.PX";
const KOPIJA = path.join(__dirname, "2164466S.px"); // rezervna kopija, če ni interneta
const MESECI = ["januar", "februar", "marec", "april", "maj", "junij",
                "julij", "avgust", "september", "oktober", "november", "december"];


async function prenesiPx() { //---------------------------------pridobivanje podatkov
  try {
    const odgovor = await fetch(PX_URL);
    if (!odgovor.ok) throw new Error("HTTP " + odgovor.status);
    const bajti = Buffer.from(await odgovor.arrayBuffer());
    fs.writeFileSync(KOPIJA, bajti); // shranimo zadnjo kopijo
    return { bajti, brezPovezave: false };
  } catch (napaka) {
    if (!fs.existsSync(KOPIJA)) throw napaka;
    return { bajti: fs.readFileSync(KOPIJA), brezPovezave: true };
  }
}


//-----------------------------------------------------------------razčlenjevanje
// Glava vsebuje vrstice oblike:
//   TITLE="Prihodi in prenočitve turistov ...";
//   STUB="OBČINE","DRŽAVA";
//   HEADING="MESEC","MERITVE";
//   VALUES("OBČINE")="SLOVENIJA","Ajdovščina",...;
// Za "DATA=" so števila, ločena s presledki. Zadnja dimenzija se spreminja
// najhitreje (vrstni red: STUB, nato HEADING).
function razcleniPx(bajti) {
  const besedilo = new TextDecoder("windows-1250").decode(bajti); // ker SURS uporablja windows-1250
  const [glava, podatki] = besedilo.split(/^DATA=/m);

  // Vse nize v narekovajih iz enega ukaza, npr. "a","b" -> ["a", "b"]
  const nizi = (s) => [...s.matchAll(/"([^"]*)"/g)].map((m) => m[1]);

  // Vrednost ključa, npr. kljuc("STUB") ali kljuc('VALUES("MESEC")')
  // Ukaz se začne na začetku vrstice in konča s ";" na koncu vrstice.
  function kljuc(ime) {
    const varnoIme = ime.replace(/[()"]/g, "\\$&");
    const zadetek = glava.match(new RegExp("^" + varnoIme + "=([\\s\\S]*?);\\s*$", "m"));
    return zadetek ? nizi(zadetek[1]) : [];
  }

  const dimenzije = [...kljuc("STUB"), ...kljuc("HEADING")];
  const vrednosti = {};
  for (const d of dimenzije) vrednosti[d] = kljuc(`VALUES("${d}")`);

  // Podatki: "-" ali ".." pomeni, da podatka ni -> null
  const stevila = podatki.split(";")[0].trim().split(/\s+/).map((z) => {
    const n = Number(z.replace(/"/g, ""));
    return Number.isNaN(n) ? null : n;
  });

  return {
    naslov: kljuc("TITLE").join(""),
    posodobljeno: kljuc("LAST-UPDATED").join(""),
    dimenzije,
    vrednosti,
    stevila,
  };
}

// Vrne eno vrednost iz tabele; izbor = { OBČINE: 3, DRŽAVA: 0, MESEC: 120, MERITVE: 1 }
function vrednostCelice(px, izbor) {
  let indeks = 0;
  for (const d of px.dimenzije) {
    indeks = indeks * px.vrednosti[d].length + izbor[d];
  }
  return px.stevila[indeks];
}


// ------------------------------------------------------filtri pa agregacije
function obdelaj(px, parametri) {
  // Časovna dimenzija je tista z vrednostmi oblike "2024M01"
  const cas = px.dimenzije.find((d) => /^\d{4}M\d{2}$/.test(px.vrednosti[d][0]));
  const vsiMeseci = px.vrednosti[cas];
  const leta = [...new Set(vsiMeseci.map((m) => Number(m.slice(0, 4))))];

  // Filtri: za vsako ostalo dimenzijo izbran indeks (privzeto "SKUPAJ"/"SLOVENIJA")
  const filtri = px.dimenzije
    .filter((d) => d !== cas)
    .map((d) => {
      const privzeto = Math.max(0, px.vrednosti[d].findIndex((v) => /skupaj|^slovenija$/i.test(v)));
      const izbran = parametri.has(d) ? Number(parametri.get(d)) : privzeto;
      return { ime: d, vrednosti: px.vrednosti[d], izbran };
    });

  const od = Number(parametri.get("od") || leta[leta.length - 7] || leta[0]);
  const doLeta = Number(parametri.get("do") || leta[leta.length - 1]);

  // Filtriranje: mesečna časovna vrsta za izbrano obdobje
  const izbor = {};
  for (const f of filtri) izbor[f.ime] = f.izbran;

  const casovnaVrsta = [];
  vsiMeseci.forEach((mesec, i) => {
    const leto = Number(mesec.slice(0, 4));
    if (leto >= od && leto <= doLeta) {
      casovnaVrsta.push({ mesec, vrednost: vrednostCelice(px, { ...izbor, [cas]: i }) });
    }
  });

  // Agregacija: povprečje za vsak koledarski mesec (jan, feb, ...)
  const povprecja = MESECI.map((_, m) => {
    const vrednosti = casovnaVrsta
      .filter((t) => Number(t.mesec.slice(5)) === m + 1 && t.vrednost !== null)
      .map((t) => t.vrednost);
    return vrednosti.length ? Math.round(vrednosti.reduce((a, b) => a + b, 0) / vrednosti.length) : 0;
  });

  // Razvrstitev v sezone glede na najboljši mesec
  const najvec = Math.max(...povprecja);
  const sezone = povprecja.map((v) =>
    v >= 0.8 * najvec ? "vrh" : v >= 0.45 * najvec ? "ramenska" : "nizka");

  return {
    naslov: px.naslov,
    posodobljeno: px.posodobljeno,
    filtri,
    leta,
    od,
    do: doLeta,
    casovnaVrsta,
    meseci: MESECI,
    povprecja,
    sezone,
  };
}




const streznik = http.createServer(async (zahteva, odgovor) => {
  const url = new URL(zahteva.url, "http://localhost");

  if (url.pathname === "/") {
    odgovor.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    odgovor.end(fs.readFileSync(path.join(__dirname, "index.html")));
  } else if (url.pathname === "/api/turizem") {
    try {
      const { bajti, brezPovezave } = await prenesiPx();
      const rezultat = obdelaj(razcleniPx(bajti), url.searchParams);
      rezultat.brezPovezave = brezPovezave;
      odgovor.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      odgovor.end(JSON.stringify(rezultat));
    } catch (napaka) {
      odgovor.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      odgovor.end(JSON.stringify({ napaka: napaka.message }));
    }
  } else {
    odgovor.writeHead(404);
    odgovor.end("Ni najdeno");
  }
});

streznik.listen(5001, () => console.log("Strežnik teče na http://localhost:5001"));
