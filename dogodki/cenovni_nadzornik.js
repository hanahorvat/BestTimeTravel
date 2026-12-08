// MIKROSTORITEV "cenovni nadzornik"
//  - iz vrste "spremljanja" prejema dogodke spremljanje.dodano / posodobljeno / odstranjeno,
//  - za vsako spremljanje preveri ceno leta (Travelpayouts, ai_iskanje/ponudbe.js),
//  - rezultat objavi kot dogodek cena.preverjena (spletna aplikacija ga pokaže uporabniku),
//  - vsa spremljanja periodično preverja znova (privzeto vsako minuto).
//
// Nadzornik ne ve, kdo je poslal dogodek, spletna aplikacija pa ne ve, kdo ga obdela:
// komponenti sta povezani samo prek dogodkovnega vodila (šibka sklopljenost).
//
// Zagon (v mapi dogodki):
//   node --env-file=../ai_iskanje/.env cenovni_nadzornik.js

const fs = require("fs");
const path = require("path");
const { Vodilo } = require("./vodilo");
const { letiPoMesecih } = require("../ai_iskanje/ponudbe");

const INTERVAL_MS = Number(process.env.INTERVAL_PREVERJANJA_MS) || 60000;
const DATOTEKA = path.join(__dirname, "..", "data", "spremljanja.json");

const vodilo = new Vodilo("cenovni nadzornik");

// ------------------------------------------------------------------ stanje (ostane po ponovnem zagonu)

const spremljanja = new Map();
try {
  for (const s of JSON.parse(fs.readFileSync(DATOTEKA, "utf8"))) spremljanja.set(s.id, s);
  console.log(`Naloženih ${spremljanja.size} spremljanj.`);
} catch {
  console.log("Ni shranjenih spremljanj.");
}

function shrani() {
  fs.writeFileSync(DATOTEKA, JSON.stringify([...spremljanja.values()], null, 2));
}

// ------------------------------------------------------------------ preverjanje cene

async function preveri(s) {
  const osnova = {
    id: s.id, destinacija: s.destinacija, iata: s.iata, odhod: s.odhod, kljuc: s.kljuc,
    noci: s.noci, osebe: s.osebe, ciljnaCena: s.ciljnaCena, zacetnaCena: s.zacetnaCena,
    preverjeno: new Date().toISOString(),
  };

  let leti;
  try {
    leti = await letiPoMesecih(s.odhod, s.iata, s.noci);
  } catch (napaka) {
    vodilo.objavi("cena.preverjena", { ...osnova, najdeno: false, sporocilo: napaka.message });
    return;
  }

  const let_ = leti[s.kljuc];
  if (!let_) {
    vodilo.objavi("cena.preverjena", { ...osnova, najdeno: false,
      sporocilo: `Travelpayouts trenutno nima cene za ${s.odhod} → ${s.iata} v izbranem mesecu.` });
    return;
  }

  const cena = Math.round(let_.cena * s.osebe);
  const prejsnjaCena = s.zadnjaCena ?? s.zacetnaCena;
  const sprememba = prejsnjaCena ? cena - prejsnjaCena : 0;

  s.zadnjaCena = cena;
  s.steviloPreverjanj = (s.steviloPreverjanj || 0) + 1;
  shrani();

  vodilo.objavi("cena.preverjena", {
    ...osnova,
    najdeno: true,
    cena,
    prejsnjaCena,
    sprememba,
    spremembaOdstotek: prejsnjaCena ? Math.round((1000 * sprememba) / prejsnjaCena) / 10 : 0,
    podCiljno: cena <= s.ciljnaCena,
    ocena: let_.ocena,                 // true = ocena iz enosmerne cene x 2
    datumOdhoda: let_.odhod,
    datumPovratka: let_.povratek,
    povezava: let_.povezava,
    steviloPreverjanj: s.steviloPreverjanj,
  });
  console.log(`  ${s.destinacija} (${s.kljuc}): ${prejsnjaCena} € → ${cena} €${cena <= s.ciljnaCena ? "  ✔ pod ciljno ceno" : ""}`);
}

// ------------------------------------------------------------------ obdelava dogodkov iz vrste

async function obdelajDogodek(kljuc, podatki) {
  console.log(`← ${kljuc} (${podatki.destinacija || podatki.id})`);

  if (kljuc === "spremljanje.dodano") {
    spremljanja.set(podatki.id, { ...podatki, zadnjaCena: null, steviloPreverjanj: 0 });
    shrani();
    await preveri(spremljanja.get(podatki.id));

  } else if (kljuc === "spremljanje.posodobljeno") {
    const s = spremljanja.get(podatki.id);
    if (!s) return;
    s.ciljnaCena = podatki.ciljnaCena;
    shrani();
    await preveri(s); // takoj preverimo, ali je cena zdaj pod novo ciljno ceno

  } else if (kljuc === "spremljanje.odstranjeno") {
    spremljanja.delete(podatki.id);
    shrani();
  }
}

// ------------------------------------------------------------------ zagon

async function periodicnoPreverjanje() {
  if (!spremljanja.size) return;
  console.log(`Periodično preverjanje ${spremljanja.size} spremljanj …`);
  for (const s of spremljanja.values()) await preveri(s);
}

(async () => {
  // prefetch 1: nadzornik vzame naslednji dogodek šele, ko je prejšnjega obdelal (in potrdil).
  // Če zaženeš več nadzornikov, si dogodke tako enakomerno razdelijo.
  await vodilo.naroci("spremljanja", obdelajDogodek, 1);
  await vodilo.povezi();
  setInterval(periodicnoPreverjanje, INTERVAL_MS);
  console.log(`Cenovni nadzornik teče, preverjanje vsakih ${INTERVAL_MS / 1000} s.`);
})();
