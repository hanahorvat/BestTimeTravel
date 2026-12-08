// Dogodki (routing key):
//   spremljanje.dodano        uporabnik je kliknil "Spremljaj ceno"
//   spremljanje.posodobljeno  uporabnik je spremenil ciljno ceno
//   spremljanje.odstranjeno   uporabnik je kliknil "Odstrani"
//   cena.preverjena           nadzornik je preveril ceno leta
//
// Če RabbitMQ ne teče, se povezava vsake 3 s poskusi znova, objavljeni dogodki pa
// počakajo v medpomnilniku in se pošljejo, ko je povezava vzpostavljena.

const amqp = require("amqplib");

const RABBITMQ_URL = process.env.RABBITMQ_URL || "amqp://localhost";
const IZMENJAVA = "btt.dogodki";
const PONOVNA_POVEZAVA_MS = 3000;

const VRSTE = {
  spremljanja: ["spremljanje.*"],
  obvestila: ["#"],
};

class Vodilo {
  constructor(ime) {
    this.ime = ime;                 // za izpise, npr. "spletna aplikacija"
    this.kanal = null;
    this.povezan = false;
    this.medpomnilnik = [];         // dogodki, ki čakajo na povezavo
    this.narocnine = [];            // ponovno jih vzpostavimo po vsaki povezavi
    this.casovnik = null;
  }

  // Povezava -> kanal -> izmenjava -> vrste z vezavami
  async povezi() {
    this.casovnik = null;
    try {
      const povezava = await amqp.connect(RABBITMQ_URL);
      povezava.on("error", () => {});              // obravnavamo v "close"
      povezava.on("close", () => this.izgubljenaPovezava());

      this.kanal = await povezava.createChannel();
      await this.kanal.assertExchange(IZMENJAVA, "topic", { durable: true });
      for (const [vrsta, vzorci] of Object.entries(VRSTE)) {
        await this.kanal.assertQueue(vrsta, { durable: true });   // vrsta preživi ponovni zagon RabbitMQ
        for (const vzorec of vzorci) await this.kanal.bindQueue(vrsta, IZMENJAVA, vzorec);
      }

      this.povezan = true;
      console.log(`[${this.ime}] povezan z RabbitMQ (${RABBITMQ_URL})`);

      for (const n of this.narocnine) await this.zacniPrejemati(n);
      if (this.medpomnilnik.length) console.log(`[${this.ime}] pošiljam ${this.medpomnilnik.length} dogodkov iz medpomnilnika`);
      while (this.medpomnilnik.length) {
        const { kljuc, podatki } = this.medpomnilnik.shift();
        this.posljiNaVodilo(kljuc, podatki);
      }
    } catch (napaka) {
      console.log(`[${this.ime}] RabbitMQ ni dosegljiv (${napaka.message}), poskusim znova čez ${PONOVNA_POVEZAVA_MS / 1000} s`);
      this.izgubljenaPovezava();
    }
  }

  izgubljenaPovezava() {
    if (this.povezan) console.log(`[${this.ime}] povezava z RabbitMQ prekinjena`);
    this.povezan = false;
    this.kanal = null;
    if (!this.casovnik) this.casovnik = setTimeout(() => this.povezi(), PONOVNA_POVEZAVA_MS);
  }

  posljiNaVodilo(kljuc, podatki) {
    const vsebina = Buffer.from(JSON.stringify(podatki));
    this.kanal.publish(IZMENJAVA, kljuc, vsebina, {
      persistent: true,                  // sporočilo preživi ponovni zagon RabbitMQ
      contentType: "application/json",
      timestamp: Date.now(),
    });
  }

  // Objava dogodka. Vrne true, če je bil poslan takoj, false, če čaka v medpomnilniku.
  objavi(kljuc, podatki) {
    if (this.povezan) {
      this.posljiNaVodilo(kljuc, podatki);
      return true;
    }
    this.medpomnilnik.push({ kljuc, podatki });
    return false;
  }

  // Naročnina na vrsto. obdelaj(kljuc, podatki) je lahko async; sporočilo potrdimo (ack)
  // šele, ko je obdelano. prefetch = koliko nepotrjenih sporočil prejemnik dobi naenkrat.
  async naroci(vrsta, obdelaj, prefetch = 1) {
    const narocnina = { vrsta, obdelaj, prefetch };
    this.narocnine.push(narocnina);
    if (this.povezan) await this.zacniPrejemati(narocnina);
  }

  async zacniPrejemati({ vrsta, obdelaj, prefetch }) {
    const kanal = this.kanal;
    await kanal.prefetch(prefetch);
    await kanal.consume(vrsta, async (sporocilo) => {
      if (!sporocilo) return;  // RabbitMQ je preklical naročnino
      let uspeh = true;
      try {
        await obdelaj(sporocilo.fields.routingKey, JSON.parse(sporocilo.content.toString()));
      } catch (napaka) {
        uspeh = false;
        console.log(`[${this.ime}] napaka pri obdelavi ${sporocilo.fields.routingKey}: ${napaka.message}`);
      }
      try {
        if (uspeh) kanal.ack(sporocilo);
        else kanal.nack(sporocilo, false, false); // pokvarjenega sporočila ne vračamo v vrsto
      } catch {
        // kanal se je medtem zaprl: RabbitMQ bo nepotrjeno sporočilo poslal znova
      }
    }, { noAck: false });
  }

  stanje() {
    return { povezan: this.povezan, vMedpomnilniku: this.medpomnilnik.length };
  }
}

module.exports = { Vodilo };