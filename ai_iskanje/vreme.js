const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const PODNEBJE = path.join(__dirname, "..", "data", "climate_data_parser.json");
const PARSER = path.join(__dirname, "..", "parser", "parser.py");
const VENV_PYTHON = path.join(__dirname, "..", ".venv", "bin", "python");
const PYTHON = fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3";

const MESECI_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function preberiPodnebje() {
  try {
    return JSON.parse(fs.readFileSync(PODNEBJE, "utf8")).destinations;
  } catch {
    return [];
  }
}

// zažene parser.py za eno destinacijo, npr.: python parser/parser.py Tokio HND Tokyo
function zazeniParser(dest) {
  return new Promise((resolve) => {
    execFile(PYTHON, [PARSER, dest.ime, dest.iata, dest.wiki], { timeout: 60000 }, (napaka, izpis) => {
      console.log("parser.py:", (izpis || "").trim() || napaka?.message);
      resolve();
    });
  });
}

// Destinacije, ki jih ni v JSON, preberemo s parserjem (vsako poskusimo le enkrat)
const zePoskuseno = new Set();
async function zagotoviPodnebje(destinacije) {
  const imamo = new Set(preberiPodnebje().map((d) => d.iata));
  for (const dest of destinacije) {
    if (!imamo.has(dest.iata) && !zePoskuseno.has(dest.iata)) {
      zePoskuseno.add(dest.iata);
      await zazeniParser(dest); // po vrsti, da si zapisi v JSON ne skačejo v besedo
    }
  }
  return preberiPodnebje();
}

// Ocena vremena 0-100 iz najvišje dnevne temperature in števila deževnih dni
function oceniVreme(temp, dezevniDnevi) {
  let ocena = 100;
  if (temp < 24) ocena -= (24 - temp) * 4;
  if (temp > 32) ocena -= (temp - 32) * 4;
  if (dezevniDnevi !== null && dezevniDnevi > 3) ocena -= (dezevniDnevi - 3) * 3;
  return Math.max(0, Math.round(ocena));
}

// Vreme za vseh 12 mesecev: [{ temp, dezevniDnevi, vremeOcena }, ...] ali null, če podatkov ni
async function vremePoMesecih(dest) {
  const podnebje = await zagotoviPodnebje([dest]);
  const klima = podnebje.find((p) => p.iata === dest.iata)?.climate;
  if (!klima) return null;

  return MESECI_EN.map((m) => {
    const temp = klima.temp_max_c?.monthly[m] ?? klima.temp_mean_c?.monthly[m] ?? null;
    const dez = klima.rainy_days?.monthly[m] ?? null;
    if (temp === null) return { temp: null, dezevniDnevi: dez, vremeOcena: null };
    return { temp, dezevniDnevi: dez, vremeOcena: oceniVreme(temp, dez) };
  });
}

module.exports = { vremePoMesecih };