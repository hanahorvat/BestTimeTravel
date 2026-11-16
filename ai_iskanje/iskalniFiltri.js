// SERIALIZACIJA JSON ODGOVORA LLM  
//
// Model vrne v obliki:
// {
//   "odhod": "LJU",
//   "destinacije": [
//     { "ime": "Lizbona", "iata": "LIS", "mesto": "Lisbon", "drzavaKoda": "PT", "wiki": "Lisbon" }
//   ],
//   "meseci": [9, 10],
//   "noci": 7,
//   "osebe": 2,
//   "maxCena": 1500,
//   "minTemp": 24,
//   "utezVreme": 0.6,
//   "povzetek": "Lizbona, september ali oktober, 7 noči za 2 osebi, do 1500 €"
// }
//
// Razred preveri vsako polje: če manjka ali je napačnega tipa, ga nastavi na privzeto vrednost.

class Destinacija {
  constructor(podatki) {
    this.ime = podatki.ime; //ime v slovenščini "Lisbona"
    this.iata = podatki.iata.toUpperCase();    // letališče ali mesto, npr. "LIS"
    this.mesto = typeof podatki.mesto === "string" ? podatki.mesto : podatki.ime; // angleško ime (za hotele)
    this.drzavaKoda = podatki.drzavaKoda.toUpperCase(); // ISO koda države, npr. "PT"
    this.wiki = typeof podatki.wiki === "string" ? podatki.wiki : this.mesto; // stran na en.wikipedia
  }

  static jeVeljavna(d) {
    return d && typeof d.ime === "string"
      && typeof d.iata === "string" && /^[A-Za-z]{3}$/.test(d.iata)
      && typeof d.drzavaKoda === "string" && /^[A-Za-z]{2}$/.test(d.drzavaKoda);
  }
}

class IskalniFiltri {
  constructor(podatki) {
    this.odhod = typeof podatki.odhod === "string" && /^[A-Za-z]{3}$/.test(podatki.odhod)
      ? podatki.odhod.toUpperCase() : "LJU"; // odhodno letališče
    this.destinacije = Array.isArray(podatki.destinacije)
      ? podatki.destinacije.filter(Destinacija.jeVeljavna).slice(0, 3).map((d) => new Destinacija(d))
      : [];
    this.meseci = IskalniFiltri.seznamStevil(podatki.meseci, 1, 12); // [] = vsi meseci
    this.noci = IskalniFiltri.celoStevilo(podatki.noci, 1, 30, 7);
    this.osebe = IskalniFiltri.celoStevilo(podatki.osebe, 1, 9, 1);
    this.maxCena = IskalniFiltri.steviloAliNull(podatki.maxCena);    // skupaj za vse osebe, v EUR
    this.minTemp = IskalniFiltri.steviloAliNull(podatki.minTemp);    // °C
    const utez = IskalniFiltri.steviloAliNull(podatki.utezVreme);
    this.utezVreme = utez !== null && utez >= 0 && utez <= 1 ? utez : 0.5; // 1 = samo vreme, 0 = samo cena
    this.povzetek = typeof podatki.povzetek === "string" ? podatki.povzetek : "";
  }

  // izlušči json iz odgovora LLM
  // pogosto ovit v ```json ... ``` ali še neko besedilo prej -> vzamemo samo del med "{" in "}"
  static izOdgovora(besedilo) {
    const zacetek = besedilo.indexOf("{");
    const konec = besedilo.lastIndexOf("}");
    if (zacetek === -1 || konec === -1) {
      throw new Error("Model ni vrnil JSON objekta.");
    }
    const podatki = JSON.parse(besedilo.slice(zacetek, konec + 1));
    return new IskalniFiltri(podatki);
  }

  // ali vreme v mesecu ustreza željam uporabnika
  ustrezaVremenu(vreme) {
    if (!vreme || vreme.temp === null) return this.minTemp === null;
    if (this.minTemp !== null) return vreme.temp >= this.minTemp;
    return vreme.vremeOcena >= 50; // brez posebnih želja izločimo le izrazito slabo vreme
  }

  // pomožne funkcije za preverjanje tipov
  static steviloAliNull(vrednost) {
    return typeof vrednost === "number" && Number.isFinite(vrednost) ? vrednost : null;
  }

  static celoStevilo(vrednost, min, max, privzeto) {
    return Number.isInteger(vrednost) && vrednost >= min && vrednost <= max ? vrednost : privzeto;
  }

  static seznamStevil(vrednost, min, max) {
    if (!Array.isArray(vrednost)) return [];
    return vrednost.filter((n) => Number.isInteger(n) && n >= min && n <= max);
  }
}

module.exports = IskalniFiltri;