// gRPC ODJEMALEC vremenske storitve
const path = require("path");
const grpc = require("@grpc/grpc-js");
const protoLoader = require("@grpc/proto-loader");

const PROTO_PATH = path.join(__dirname, "..", "parser", "vreme.proto");

// .proto datoteko prevedemo v nastavek med izvajanjem
const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});
const vreme = grpc.loadPackageDefinition(packageDefinition).vreme;
const client = new vreme.VremenskaStoritev("localhost:50051", grpc.credentials.createInsecure());

const NI_STREZNIKA = "Vremenski gRPC strežnik ne teče (zaženi: python parser/vreme_streznik.py)";

function besediloNapake(napaka) {
  return napaka.code === grpc.status.UNAVAILABLE ? NI_STREZNIKA : napaka.details || napaka.message;
}

// preprost RPC klic kot Promise: await klic("PridobiVreme", { ... })
function klic(metoda, zahtevek) {
  return new Promise((resolve, reject) => {
    client[metoda](zahtevek, (napaka, odgovor) => {
      if (napaka) reject(new Error(besediloNapake(napaka)));
      else resolve(odgovor);
    });
  });
}

// Destinacija za sporočilo Destinacija iz vreme.proto
const destinacija = (d) => ({ ime: d.ime, iata: d.iata, wiki: d.wiki || d.mesto || d.ime });

// 1. PridobiVreme -> { najdeno, sporocilo, vir, meseci: [12 x MesecVreme] }
function pridobiVreme(d) {
  return klic("PridobiVreme", { destinacija: destinacija(d) });
}

// 2. SeznamDestinacij -> [{ ime, iata, vir }]
async function seznamDestinacij() {
  return (await klic("SeznamDestinacij", {})).destinacije;
}

// 3. NajboljsiMeseci -> [MesecVreme], najlepši prvi
async function najboljsiMeseci(d, minTemp, stevilo) {
  const odgovor = await klic("NajboljsiMeseci", {
    destinacija: destinacija(d),
    minTemp: minTemp ?? 0,
    imaMinTemp: minTemp !== null && minTemp !== undefined,
    stevilo: stevilo || 3,
  });
  return odgovor.meseci;
}

// 4. OsveziDestinacije (tok): naNapredek se pokliče za vsako sporočilo sproti
function osveziDestinacije(destinacije, naNapredek, naKonec, naNapako) {
  const tok = client.OsveziDestinacije({ destinacije: destinacije.map(destinacija) });
  tok.on("data", naNapredek);
  tok.on("end", naKonec);
  tok.on("error", (napaka) => naNapako(besediloNapake(napaka)));
  return tok; // tok.cancel() prekine osveževanje
}

module.exports = { pridobiVreme, seznamDestinacij, najboljsiMeseci, osveziDestinacije };