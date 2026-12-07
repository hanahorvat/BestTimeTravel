// ODJEMALEC poimenovane cevi do statističnega procesa (cevi/statistika.js).
//
// Če statistični proces ni na voljo, aplikacija deluje naprej:
//  - zapisi (iskanja, priporočila) počakajo v čakalni vrsti in se pošljejo, ko se proces zažene,
//  - odjemalec se vsake 3 sekunde poskusi znova povezati,
//  - vprašanje za statistiko ima časovno omejitev, da stran nikoli ne čaka v nedogled.

const net = require("net");
const { POT_CEVI } = require("../cevi/pot");

const PONOVNA_POVEZAVA_MS = 3000;
const CASOVNA_OMEJITEV_MS = 2000;
const NAJVEC_V_VRSTI = 500;

let povezava = null;
let povezan = false;
let casovnikPovezave = null;
const cakalnaVrsta = [];          // sporočila, ki še niso bila poslana
const cakajoOdgovor = new Map();  // id -> { resolve, reject, casovnik }
let naslednjiId = 1;

function povezi() {
  casovnikPovezave = null;
  povezava = net.createConnection(POT_CEVI);
  povezava.setEncoding("utf8");

  povezava.on("connect", () => {
    povezan = true;
    console.log("Povezan s statističnim procesom (poimenovana cev).");
    // pošljemo vse, kar je čakalo
    if (cakalnaVrsta.length) console.log(`Pošiljam ${cakalnaVrsta.length} zapisov iz čakalne vrste.`);
    while (cakalnaVrsta.length) povezava.write(JSON.stringify(cakalnaVrsta.shift()) + "\n");
  });

  // odgovore zbiramo do znaka \n in jih povežemo z vprašanjem po id
  let medpomnilnik = "";
  povezava.on("data", (kos) => {
    medpomnilnik += kos;
    let konec;
    while ((konec = medpomnilnik.indexOf("\n")) !== -1) {
      const vrstica = medpomnilnik.slice(0, konec);
      medpomnilnik = medpomnilnik.slice(konec + 1);
      let sporocilo;
      try {
        sporocilo = JSON.parse(vrstica);
      } catch {
        continue; // pokvarjeno sporočilo preskočimo, spletni strežnik ne sme pasti
      }
      const cakajoc = cakajoOdgovor.get(sporocilo.id);
      if (!cakajoc) continue;
      clearTimeout(cakajoc.casovnik);
      cakajoOdgovor.delete(sporocilo.id);
      if (sporocilo.tip === "napaka") cakajoc.reject(new Error(sporocilo.sporocilo));
      else cakajoc.resolve(sporocilo.podatki);
    }
  });

  povezava.on("error", () => {}); // proces ne teče -> obravnavamo v "close"
  povezava.on("close", () => {
    if (povezan) console.log("Povezava s statističnim procesom prekinjena.");
    povezan = false;
    for (const [id, cakajoc] of cakajoOdgovor) {
      clearTimeout(cakajoc.casovnik);
      cakajoc.reject(new Error("Povezava s statističnim procesom je bila prekinjena."));
      cakajoOdgovor.delete(id);
    }
    // čez nekaj sekund poskusimo znova
    if (!casovnikPovezave) casovnikPovezave = setTimeout(povezi, PONOVNA_POVEZAVA_MS);
  });
}

// Zapis (brez odgovora): pošljemo takoj ali shranimo v čakalno vrsto
function zapisi(tip, podatki) {
  const sporocilo = { tip, podatki };
  if (povezan) {
    povezava.write(JSON.stringify(sporocilo) + "\n");
  } else {
    if (cakalnaVrsta.length >= NAJVEC_V_VRSTI) cakalnaVrsta.shift(); // najstarejšega zavržemo
    cakalnaVrsta.push(sporocilo);
  }
}

// Vprašanje (z odgovorom): vrne Promise, ki se razreši z odgovorom ali zavrne po časovni omejitvi
function vprasaj(tip) {
  return new Promise((resolve, reject) => {
    if (!povezan) {
      reject(new Error("Statistični proces trenutno ni na voljo."));
      return;
    }
    const id = naslednjiId++;
    const casovnik = setTimeout(() => {
      cakajoOdgovor.delete(id);
      reject(new Error("Statistični proces se ni odzval pravočasno."));
    }, CASOVNA_OMEJITEV_MS);
    cakajoOdgovor.set(id, { resolve, reject, casovnik });
    povezava.write(JSON.stringify({ tip, id }) + "\n");
  });
}

function stanje() {
  return { povezan, vCakalniVrsti: cakalnaVrsta.length };
}

povezi(); // povezovati se začnemo takoj ob zagonu spletnega strežnika

module.exports = { zapisi, vprasaj, stanje };
