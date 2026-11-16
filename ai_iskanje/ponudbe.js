const TP_URL = "https://api.travelpayouts.com/aviasales/v3/grouped_prices";
const LITE_URL = "https://api.liteapi.travel/v3.0";

// ---------------------------------------------------------------------------
// LETI: najcenejši povratni let za vsak mesec (iz predpomnilnika Aviasales)
// ---------------------------------------------------------------------------
// Vrne npr. { "2027-03": { cena: 189, odhod: "2027-03-14", povratek: "2027-03-21", ... }, ... }
// En klic Travelpayouts: najcenejša shranjena cena za vsak mesec
async function grupiraneCene(odhod, cilj, dodatniParametri) {
  const token = process.env.TRAVELPAYOUTS_TOKEN;
  if (!token) throw new Error("manjka TRAVELPAYOUTS_TOKEN v .env");

  const parametri = new URLSearchParams({
    origin: odhod,                      // IATA koda mesta ali letališča, npr. LJU
    destination: cilj,                  // npr. LIS
    group_by: "month",                  // najcenejša cena za vsak mesec
    currency: "eur",
    ...dodatniParametri,
  });
  const odgovor = await fetch(`${TP_URL}?${parametri}`, { headers: { "X-Access-Token": token } });
  const json = await odgovor.json();
  if (!odgovor.ok || json.success === false) {
    throw new Error("Travelpayouts: " + (json.error || json.message || "HTTP " + odgovor.status));
  }
  return json.data || {};
}

// Travelpayouts ima samo cene iz nedavnih iskanj drugih uporabnikov, zato:
//  1. najprej poiščemo povratne lete z ustrezno dolžino bivanja,
//  2. za mesece brez njih vzamemo katerikoli let; enosmerna cena x 2 je označena kot ocena.
async function letiPoMesecih(odhod, cilj, noci) {
  const povratni = await grupiraneCene(odhod, cilj, {
    min_trip_duration: Math.max(1, noci - 2), // dolžina bivanja ± 2 dni
    max_trip_duration: noci + 2,
  });
  const vsi = await grupiraneCene(odhod, cilj, {});

  const leti = {};
  for (const [mesec, l] of Object.entries(vsi)) leti[mesec] = pretvoriLet(l);
  for (const [mesec, l] of Object.entries(povratni)) leti[mesec] = pretvoriLet(l); // imajo prednost
  return leti;
}

function pretvoriLet(l) {
  const enosmerni = !l.return_at;
  return {
    cena: enosmerni ? l.price * 2 : l.price,  // cena za tja in nazaj
    ocena: enosmerni,                         // true = ocena iz enosmerne cene
    odhod: l.departure_at ? l.departure_at.slice(0, 10) : null,
    povratek: l.return_at ? l.return_at.slice(0, 10) : null,
    prevoznik: l.airline,
    prestopi: l.transfers,
    povezava: l.link ? "https://www.aviasales.com" + l.link : null,
  };
}

// ---------------------------------------------------------------------------
// HOTELI: seznam hotelov v mestu + najnižja cena za izbrane datume
// ---------------------------------------------------------------------------
async function liteApi(pot, moznosti = {}) {
  const kljuc = process.env.LITEAPI_KEY;
  if (!kljuc) throw new Error("manjka LITEAPI_KEY v .env");
  const odgovor = await fetch(LITE_URL + pot, {
    ...moznosti,
    headers: { "X-API-Key": kljuc, "Content-Type": "application/json", accept: "application/json" },
  });
  const json = await odgovor.json();
  if (!odgovor.ok) throw new Error("LiteAPI: " + (json.error?.message || json.message || "HTTP " + odgovor.status));
  return json;
}

const hoteliVMestu = {}; // predpomnilnik: seznam hotelov za vsako mesto preberemo le enkrat

async function seznamHotelov(mesto, drzavaKoda) {
  const kljuc = mesto + "," + drzavaKoda;
  if (!hoteliVMestu[kljuc]) {
    const parametri = new URLSearchParams({ cityName: mesto, countryCode: drzavaKoda, limit: 20 });
    const json = await liteApi("/data/hotels?" + parametri);
    hoteliVMestu[kljuc] = (json.data || []).map((h) => ({ id: h.id, ime: h.name, zvezdice: h.stars }));
  }
  return hoteliVMestu[kljuc];
}

// Najcenejši hotel v mestu za dane datume; vrne { cena, ime, zvezdice } ali null
async function najcenejsiHotel(mesto, drzavaKoda, prihod, odhod, osebe) {
  const hoteli = await seznamHotelov(mesto, drzavaKoda);
  if (!hoteli.length) return null;

  const json = await liteApi("/hotels/min-rates", {
    method: "POST",
    body: JSON.stringify({
      hotelIds: hoteli.map((h) => h.id),
      occupancies: [{ adults: osebe, children: [] }],
      checkin: prihod,
      checkout: odhod,
      currency: "EUR",
      guestNationality: "SI",
      timeout: 10,
    }),
  });

  const cene = (json.data || []).filter((c) => typeof c.price === "number");
  if (!cene.length) return null;
  const najcenejsa = cene.reduce((a, b) => (b.price < a.price ? b : a));
  const hotel = hoteli.find((h) => h.id === najcenejsa.hotelId);
  return { cena: Math.round(najcenejsa.price), ime: hotel?.ime || najcenejsa.hotelId, zvezdice: hotel?.zvezdice ?? null };
}

module.exports = { letiPoMesecih, najcenejsiHotel };