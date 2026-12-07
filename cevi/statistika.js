// Protokol: JSON sporočila, eno na vrstico (zaključeno z \n), v obe smeri.
//   odjemalec -> strežnik  { tip: "iskanje",     podatki: {...} }
//   odjemalec -> strežnik  { tip: "priporocilo", podatki: {...} }
//   odjemalec -> strežnik  { tip: "statistika",  id: 7 }
//   strežnik  -> odjemalec { tip: "statistika",  id: 7, podatki: {...} }
//   strežnik  -> odjemalec { tip: "napaka",      id: 7, sporocilo: "..." }
//
// Podatki se shranjujejo v data/statistika.json, zato ostanejo po ponovnem zagonu.
//
// Zagon (v mapi cevi):  node statistika.js

const net = require("net");
const fs = require("fs");
const path = require("path");
const { POT_CEVI } = require("./pot");

const DATOTEKA = path.join(__dirname, "..", "data", "statistika.json");
const NAJVEC_ZAPISOV = 1000; // hranimo samo zadnjih 1000 iskanj in priporočil

const MESECI = ["januar", "februar", "marec", "april", "maj", "junij",
                "julij", "avgust", "september", "oktober", "november", "december"];

// ------------------------------------------------------------------ podatki

let podatki = { iskanja: [], priporocila: [] };
try {
  podatki = JSON.parse(fs.readFileSync(DATOTEKA, "utf8"));
  console.log(`Naloženih ${podatki.iskanja.length} iskanj in ${podatki.priporocila.length} priporočil.`);
} catch {
  console.log("Statistika je prazna (data/statistika.json še ne obstaja).");
}

function shrani() {
  podatki.iskanja = podatki.iskanja.slice(-NAJVEC_ZAPISOV);
  podatki.priporocila = podatki.priporocila.slice(-NAJVEC_ZAPISOV);
  fs.writeFileSync(DATOTEKA, JSON.stringify(podatki, null, 2));
}

// ------------------------------------------------------------------ obdelava

// prešteje pojavitve in vrne najpogostejše: [{ ime, stevilo }]
function najpogostejsi(seznam, koliko = 5) {
  const stevci = new Map();
  for (const x of seznam) stevci.set(x, (stevci.get(x) || 0) + 1);
  return [...stevci.entries()]
    .map(([ime, stevilo]) => ({ ime, stevilo }))
    .sort((a, b) => b.stevilo - a.stevilo)
    .slice(0, koliko);
}

const povprecje = (stevila) => (stevila.length ? Math.round(stevila.reduce((a, b) => a + b, 0) / stevila.length) : null);

function izracunajStatistiko() {
  const { iskanja, priporocila } = podatki;

  // za vsako destinacijo: najpogosteje priporočen mesec in povprečna cena
  const poDestinacijah = new Map();
  for (const p of priporocila) {
    if (!poDestinacijah.has(p.iata)) poDestinacijah.set(p.iata, []);
    poDestinacijah.get(p.iata).push(p);
  }
  const priporoceniMeseciPoDestinacijah = [...poDestinacijah.values()]
    .map((seznam) => ({
      destinacija: seznam[0].ime,
      iata: seznam[0].iata,
      mesec: najpogostejsi(seznam.map((p) => MESECI[p.mesec - 1]), 1)[0].ime,
      povprecnaCena: povprecje(seznam.map((p) => p.skupaj)),
      povprecniPrihranek: povprecje(seznam.map((p) => p.prihranek)),
      steviloAnaliz: seznam.length,
    }))
    .sort((a, b) => b.steviloAnaliz - a.steviloAnaliz)
    .slice(0, 8);

  return {
    steviloIskanj: iskanja.length,
    steviloAnaliz: priporocila.length,
    najboljIskaneDestinacije: najpogostejsi(iskanja.flatMap((i) => i.destinacije.map((d) => d.ime))),
    odhodnaLetalisca: najpogostejsi(iskanja.map((i) => i.odhod)),
    priporoceniMeseci: najpogostejsi(priporocila.map((p) => MESECI[p.mesec - 1]), 6),
    povprecniProracun: povprecje(iskanja.filter((i) => i.maxCena).map((i) => i.maxCena)),
    povprecnaCenaPriporocila: povprecje(priporocila.map((p) => p.skupaj)),
    povprecniPrihranek: povprecje(priporocila.map((p) => p.prihranek)),
    delezVremePomembnejse: iskanja.length
      ? Math.round((100 * iskanja.filter((i) => i.utezVreme > 0.5).length) / iskanja.length) : null,
    priporoceniMeseciPoDestinacijah,
    zadnjaIskanja: iskanja.slice(-5).reverse(),
  };
}

// ------------------------------------------------------------------ sporočila

function obdelajSporocilo(sporocilo, odgovori) {
  switch (sporocilo.tip) {
    case "iskanje":
      podatki.iskanja.push({ ...sporocilo.podatki, prejeto: new Date().toISOString() });
      shrani();
      console.log(`+ iskanje: ${sporocilo.podatki.odhod} → ${sporocilo.podatki.destinacije.map((d) => d.iata).join(", ")}`);
      break;

    case "priporocilo":
      podatki.priporocila.push({ ...sporocilo.podatki, prejeto: new Date().toISOString() });
      shrani();
      console.log(`+ priporočilo: ${sporocilo.podatki.ime}, ${MESECI[sporocilo.podatki.mesec - 1]}, ${sporocilo.podatki.skupaj} €`);
      break;

    case "statistika":
      odgovori({ tip: "statistika", id: sporocilo.id, podatki: izracunajStatistiko() });
      break;

    default:
      odgovori({ tip: "napaka", id: sporocilo.id, sporocilo: "Neznan tip sporočila: " + sporocilo.tip });
  }
}

// ------------------------------------------------------------------ poimenovana cev

const streznik = net.createServer((povezava) => {
  console.log("Odjemalec se je povezal.");
  const odgovori = (sporocilo) => povezava.write(JSON.stringify(sporocilo) + "\n");

  // podatki lahko pridejo v kosih: zbiramo jih do znaka \n
  let medpomnilnik = "";
  povezava.setEncoding("utf8");
  povezava.on("data", (kos) => {
    medpomnilnik += kos;
    let konec;
    while ((konec = medpomnilnik.indexOf("\n")) !== -1) {
      const vrstica = medpomnilnik.slice(0, konec);
      medpomnilnik = medpomnilnik.slice(konec + 1);
      if (!vrstica.trim()) continue;
      try {
        obdelajSporocilo(JSON.parse(vrstica), odgovori);
      } catch (napaka) {
        odgovori({ tip: "napaka", sporocilo: "Neveljavno sporočilo: " + napaka.message });
      }
    }
  });
  povezava.on("close", () => console.log("Odjemalec se je odklopil."));
  povezava.on("error", () => {}); // npr. odjemalec se je nenadoma ustavil
});

function zazeni() {
  streznik.listen(POT_CEVI, () => console.log("Statistični proces posluša na poimenovani cevi " + POT_CEVI));
}

// Na macOS/Linux cev ostane kot datoteka, če se proces nepravilno ustavi.
// Preverimo, ali kdo posluša: če ne, staro datoteko izbrišemo.
if (process.platform !== "win32" && fs.existsSync(POT_CEVI)) {
  const test = net.createConnection(POT_CEVI);
  test.on("connect", () => {
    console.log("Statistični proces že teče.");
    process.exit(1);
  });
  test.on("error", () => {
    fs.unlinkSync(POT_CEVI);
    zazeni();
  });
} else {
  zazeni();
}

// ob Ctrl + C cev pospravimo
process.on("SIGINT", () => {
  streznik.close();
  if (process.platform !== "win32" && fs.existsSync(POT_CEVI)) fs.unlinkSync(POT_CEVI);
  console.log("\nStatistični proces ustavljen.");
  process.exit(0);
});