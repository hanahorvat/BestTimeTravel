import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
import requests
from bs4 import BeautifulSoup

# Zagon:
#   python parser/parser.py                      -> vse destinacije s spodnjega seznama
#   python parser/parser.py Tokio HND Tokyo      -> samo ena destinacija: ime, IATA, stran na en.wikipedia
# Rezultat se doda v data/climate_data_parser.json (obstoječe destinacije ostanejo).

DESTINATIONS = [
    {"name": "Bali (Denpasar)", "iata": "DPS", "wiki": "Denpasar"},
    {"name": "Lizbona", "iata": "LIS", "wiki": "Lisbon"},
    {"name": "Barcelona", "iata": "BCN", "wiki": "Barcelona"},
    {"name": "Bangkok", "iata": "BKK", "wiki": "Bangkok"},
    {"name": "Dubrovnik", "iata": "DBV", "wiki": "Dubrovnik"},
]

BASE_URL = "https://en.wikipedia.org/wiki/"

HEADERS = {
    "User-Agent": "BestTimeTravel-student-project/1.0"
}

MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
          "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

ROW_PATTERNS = { #ključne besede, ker nimajo vse treni istih tabel
    "temp_max_c":      [r"mean daily maximum", r"average high"],
    "temp_mean_c":     [r"daily mean", r"average mean"],
    "temp_min_c":      [r"mean daily minimum", r"average low"],
    "precipitation_mm": [r"average precipitation mm", r"average rainfall mm",
                         r"precipitation mm", r"rainfall mm"],
    "rainy_days":      [r"average precipitation days", r"average rainy days",
                        r"precipitation days", r"rainy days"],
    "sunshine_hours":  [r"mean monthly sunshine hours", r"monthly sunshine hours"],
    "humidity_pct":    [r"average relative humidity"],
}

OUTPUT_FILE = Path(__file__).resolve().parent.parent / "data" / "climate_data_parser.json"


def fetch_html(page: str) -> str:
    response = requests.get(BASE_URL + page.replace(" ", "_"), headers=HEADERS, timeout=20)
    response.raise_for_status()
    return response.text


def find_climate_table(soup: BeautifulSoup): # Poišče prvo tabelo, katere naslov se začne s 'Climate data for'
    for table in soup.find_all("table", class_="wikitable"):
        caption = table.find("caption")
        title = caption.get_text(" ", strip=True) if caption else ""
        if not title:
            first_row = table.find("tr")
            title = first_row.get_text(" ", strip=True) if first_row else ""
        if "climate data for" in title.lower():
            return table, title
    return None, None


def parse_number(text: str): # iz celice prebere prvo vrednost (našo)
    text = text.replace("−", "-").replace(",", "")
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    return float(match.group()) if match else None


def normalize_label(text: str) -> str: # poenostavi ime vrstice
    text = re.sub(r"\[.*?\]", "", text)
    text = text.replace("°C", " c ").replace("°F", " f ")
    text = re.sub(r"[()]", " ", text)
    return re.sub(r"\s+", " ", text).strip().lower()


def match_key(label: str): # vrne ključ iz ROW_PATTERNS, ki ustreza imenu vrstice, ali None.
    padded = f" {label} "
    imperial = " f " in padded or "inch" in label
    metric = " c " in padded or "mm" in label
    if imperial and not metric:
        return None
    for key, patterns in ROW_PATTERNS.items():
        if any(re.search(p, label) for p in patterns):
            return key
    return None


def parse_climate_table(table) -> dict: 
    result = {}
    for row in table.find_all("tr"):
        header = row.find("th")
        cells = row.find_all("td")
        if header is None or len(cells) < 12:
            continue
        key = match_key(normalize_label(header.get_text(" ", strip=True)))
        if key is None or key in result:   # prva ujemajoča vrstica zmaga
            continue
        values = [parse_number(c.get_text(" ", strip=True)) for c in cells[:12]]
        year = parse_number(cells[12].get_text(" ", strip=True)) if len(cells) > 12 else None
        result[key] = {"monthly": dict(zip(MONTHS, values)), "year": year}
    return result


def scrape_destination(dest: dict) -> dict: #Prenese in razčleni podatke za eno destinacijo
    html = fetch_html(dest["wiki"])
    soup = BeautifulSoup(html, "html.parser")
    table, title = find_climate_table(soup)
    if table is None:
        raise ValueError("tabele 'Climate data for ...' ni na strani") #tu bi šlo potem klicat API v primeru da ne najde na strani
    return {
        "name": dest["name"],
        "iata": dest["iata"],
        "source_url": BASE_URL + dest["wiki"].replace(" ", "_"),
        "table_title": title,
        "climate": parse_climate_table(table),
    }


def save(results, errors): # nove rezultate doda v obstoječo datoteko (ista IATA koda se zamenja)
    data = {"destinations": []}
    if OUTPUT_FILE.exists():
        data = json.loads(OUTPUT_FILE.read_text(encoding="utf-8"))
    new_codes = {r["iata"] for r in results}
    data["destinations"] = [d for d in data["destinations"] if d["iata"] not in new_codes] + results
    data["errors"] = errors
    OUTPUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def main():
    if len(sys.argv) == 4: # ena destinacija iz ukazne vrstice (tako parser kliče ai_iskanje/server.js)
        destinations = [{"name": sys.argv[1], "iata": sys.argv[2], "wiki": sys.argv[3]}]
    else: # vse destinacije s seznama zgoraj
        destinations = DESTINATIONS

    results, errors = [], []
    for dest in destinations:
        try:
            data = scrape_destination(dest)
            results.append(data)
            print(f"OK   {dest['name']}: {', '.join(data['climate'].keys())}")
        except Exception as exc:
            errors.append({"name": dest["name"], "iata": dest["iata"], "error": str(exc)})
            print(f"NAPAKA {dest['name']}: {exc}")
        if len(destinations) > 1:
            time.sleep(1)  # vljudnost do strežnika

    save(results, errors)
    if errors and not results:
        sys.exit(1)


if __name__ == "__main__":
    main()