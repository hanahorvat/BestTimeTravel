// Razred, v katerega serializiramo JSON odgovor modela LLM.
//
// Model vrne v obliki:
// {
//   "meseci": [10],
//   "maxCena": 900,
//   "minTemp": 24,
//   "minVremeOcena": null,
//   "regije": ["Sredozemlje"],
//   "brezOpozoril": true,
//   "maxNoci": null,
//   "razvrsti": "cena",
//   "povzetek": "Toplo (vsaj 24 °C), oktober, Sredozemlje, do 900 €"
// }
//
// Razred preveri vsako polje: če manjka ali je napačnega tipa, ga nastavi na privzeto vrednost (null = filter se ne uporabi). Tako aplikacija ne pade, tudi če model vrne nepopoln JSON.

class IskalniFiltri {
  constructor(podatki) {
    this.meseci = IskalniFiltri.seznamStevil(podatki.meseci, 1, 12); // 1 = januar
    this.maxCena = IskalniFiltri.steviloAliNull(podatki.maxCena);     // let + hotel v EUR
    this.minTemp = IskalniFiltri.steviloAliNull(podatki.minTemp);     // °C
    this.minVremeOcena = IskalniFiltri.steviloAliNull(podatki.minVremeOcena); // 0-100
    this.regije = Array.isArray(podatki.regije) ? podatki.regije.filter((r) => typeof r === "string") : [];
    this.brezOpozoril = podatki.brezOpozoril === true;               // brez neviht, monsuna ...
    this.maxNoci = IskalniFiltri.steviloAliNull(podatki.maxNoci);
    this.razvrsti = podatki.razvrsti === "vreme" ? "vreme" : "cena";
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

  // pogleda če ponudba ustreza vsem filtrom
  ustreza(ponudba) {
    const mesec = Number(ponudba.datumOdhoda.slice(5, 7));
    if (this.meseci.length && !this.meseci.includes(mesec)) return false;
    if (this.maxCena !== null && ponudba.skupnaCena > this.maxCena) return false;
    if (this.minTemp !== null && ponudba.temp < this.minTemp) return false;
    if (this.minVremeOcena !== null && ponudba.vremeOcena < this.minVremeOcena) return false;
    if (this.regije.length && !this.regije.includes(ponudba.regija)) return false;
    if (this.brezOpozoril && ponudba.opozorilo) return false;
    if (this.maxNoci !== null && ponudba.noci > this.maxNoci) return false;
    return true;
  }

  // pomožni funkciji samo za preverjanje tipov
  static steviloAliNull(vrednost) {
    return typeof vrednost === "number" && Number.isFinite(vrednost) ? vrednost : null;
  }

  static seznamStevil(vrednost, min, max) {
    if (!Array.isArray(vrednost)) return [];
    return vrednost.filter((n) => Number.isInteger(n) && n >= min && n <= max);
  }
}

module.exports = IskalniFiltri;