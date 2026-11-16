// Analiza destinacije: vreme (gRPC, Python), leti in hoteli (API-ji) -> priporočen mesec.
//
// Funkcija analiziraj je "async generator": z yield vrne sporočilo takoj, ko je
// izračunano, server.js pa ga takoj pošlje brskalniku (Server-Sent Events).
// Zato se tabela v brskalniku polni sproti, mesec za mesecem.

const { pridobiVreme } = require("./vreme");
const { letiPoMesecih, najcenejsiHotel } = require("./ponudbe");

const MESECI = ["januar", "februar", "marec", "april", "maj", "junij",
                "julij", "avgust", "september", "oktober", "november", "december"];

// 12 mesecev od tega meseca naprej, npr. [{ kljuc: "2026-11", mesec: 11 }, ...]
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
    const vremenskeTocke = v.vreme.imaPodatek ? v.vreme.vremeOcena : 50;
    v.tocke = Math.round(utezVreme * vremenskeTocke + (1 - utezVreme) * cenovneTocke);
  }
}

// Ali vreme ustreza željam (minTemp), sicer izločimo le izrazito slabo vreme
function ustrezaVremenu(vreme, z) {
  if (!vreme.imaPodatek) return !z.imaMinTemp;
  if (z.imaMinTemp) return vreme.temp >= z.minTemp;
  return vreme.vremeOcena >= 50;
}

// Datumi za hotel: dan leta, sicer 15. v mesecu; nikoli v preteklosti
function datumiBivanja(v, noci) {
  const jutri = dodajDni(new Date().toISOString().slice(0, 10), 1);
  const prihod = [v.let.odhod, `${v.kljuc}-15`, jutri].find((d) => d && d >= jutri);
  const odhod = v.let.povratek && v.let.povratek > prihod ? v.let.povratek : dodajDni(prihod, noci);
  return { prihod, odhod };
}

// Vrstica tabele, kot jo prejme brskalnik
function sporociloMeseca(v) {
  return {
    vrsta: "mesec",
    kljuc: v.kljuc,
    vreme: v.vreme,
    let: v.let,
    hotel: v.hotel,
    skupaj: v.skupaj || 0,
    tocke: v.tocke || 0,
    nadProracunom: Boolean(v.nadProracunom),
  };
}

const opozorilo = (besedilo) => ({ vrsta: "opozorilo", sporocilo: besedilo });

// Vreme za vseh 12 mesecev prek gRPC (vremenska storitev v Pythonu)
async function vremeZaDestinacijo(dest) {
  const odgovor = await pridobiVreme(dest);
  if (!odgovor.najdeno) {
    return Array.from({ length: 12 }, (_, i) => ({ mesec: i + 1, imaPodatek: false, temp: 0, dezevniDnevi: 0, vremeOcena: 0 }));
  }
  return odgovor.meseci;
}

// Leti v obliki sporočil Let, urejeni po mesecih
async function letiZaRelacijo(odhod, cilj, noci) {
  const leti = await letiPoMesecih(odhod, cilj, noci);
  return Object.entries(leti)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([kljuc, l]) => ({ kljuc, ...l, povratek: l.povratek || "", odhod: l.odhod || "", povezava: l.povezava || "", prestopi: l.prestopi ?? 0 }));
}

async function* analiziraj(z) {
  const dest = z.destinacija;
  const noci = z.noci || 7;
  const osebe = z.osebe || 1;

  // 1. vreme (parser) in leti (Travelpayouts)
  const vreme = await vremeZaDestinacijo(dest);
  if (!vreme.some((m) => m.imaPodatek)) {
    yield opozorilo(`Parser za ${dest.ime} ni našel podnebnih podatkov (stran "${dest.wiki}" na Wikipediji).`);
  }

  let leti = [];
  try {
    leti = await letiZaRelacijo(z.odhod, dest.iata, noci);
    if (!leti.length) yield opozorilo(`Ni podatkov o letih ${z.odhod} → ${dest.iata}. Poskusi drugo odhodno letališče (npr. ZAG, VCE, VIE).`);
  } catch (napaka) {
    yield opozorilo(napaka.message);
  }

  // 2. vrstica za vsak izbran mesec -> takoj pošljemo odjemalcu
  const vrstice = naslednjihDvanajst()
    .filter(({ mesec }) => !z.meseci.length || z.meseci.includes(mesec))
    .map(({ kljuc, mesec }) => ({
      kljuc,
      vreme: vreme[mesec - 1],
      let: leti.find((l) => l.kljuc === kljuc) || null,
      hotel: null,
    }));
  for (const v of vrstice) yield sporociloMeseca(v);

  if (leti.length && !vrstice.some((v) => v.let)) {
    yield opozorilo(`Travelpayouts nima shranjenih cen letov ${z.odhod} → ${dest.iata} za izbrane mesece. ` +
      `Cene so na voljo za: ${leti.map((l) => MESECI[Number(l.kljuc.slice(5)) - 1] + " " + l.kljuc.slice(0, 4)).join(", ")}.`);
  }

  // 3. kandidati: meseci z letom in vremenom po željah; 3 najboljši dobijo še hotel
  let kandidati = vrstice.filter((v) => v.let && ustrezaVremenu(v.vreme, z));
  if (!kandidati.length) kandidati = vrstice.filter((v) => v.let);
  if (!kandidati.length) return;

  tockuj(kandidati, z.utezVreme, (v) => v.let.cena * osebe);
  kandidati = kandidati.sort((a, b) => b.tocke - a.tocke).slice(0, 3);

  let napakaHotela = null;
  for (const v of kandidati) {
    const { prihod, odhod } = datumiBivanja(v, noci);
    try {
      v.hotel = await najcenejsiHotel(dest.mesto, dest.drzavaKoda, prihod, odhod, osebe);
    } catch (napaka) {
      if (napaka.message !== napakaHotela) yield opozorilo(napaka.message);
      napakaHotela = napaka.message;
    }
    v.hotel = v.hotel ? { najden: true, ...v.hotel, zvezdice: v.hotel.zvezdice || 0 } : null;
    v.skupaj = v.let.cena * osebe + (v.hotel ? v.hotel.cena : 0);
    v.nadProracunom = z.maxCena > 0 && v.skupaj > z.maxCena;
    v.tocke = 0;
    yield sporociloMeseca(v); // posodobljena vrstica s hotelom
  }

  // 4. končne točke s skupno ceno (let + hotel) in priporočilo
  tockuj(kandidati, z.utezVreme, (v) => v.skupaj);
  for (const v of kandidati) yield sporociloMeseca(v);

  const najboljsi = [...kandidati].sort((a, b) => (a.nadProracunom - b.nadProracunom) || (b.tocke - a.tocke))[0];
  const najdrazjiLet = Math.max(...vrstice.filter((v) => v.let).map((v) => v.let.cena * osebe));
  yield { vrsta: "priporocilo", kljuc: najboljsi.kljuc, prihranek: najdrazjiLet - najboljsi.let.cena * osebe };
}

module.exports = { analiziraj, vremeZaDestinacijo, letiZaRelacijo, najcenejsiHotel };