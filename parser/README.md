# Parser podnebnih podatkov in vremenska gRPC storitev
 
Razčlenjevalnik prebere tabele **"Climate data for ..."** z angleške Wikipedije
in jih shrani v `data/climate_data_parser.json`. Iz teh podatkov aplikacija
BestTimeTravel določi mesece z ugodnim vremenom.
 
Parser lahko uporabljaš na dva načina:
 
1. **samostojno** iz ukazne vrstice (`parser.py`);
2. kot **gRPC strežnik** (`vreme_streznik.py`), ki ga kliče spletna aplikacija
   v JavaScriptu (`ai_iskanje`). gRPC tako povezuje Python in JavaScript.

## Datoteke
 
| Datoteka               | Opis                                                        |
|------------------------|-------------------------------------------------------------|
| `parser.py`            | razčlenjevalnik Wikipedije (requests + BeautifulSoup)       |
| `vreme.proto`          | definicija gRPC storitve in sporočil                        |
| `vreme_streznik.py`    | gRPC strežnik, ki uporablja funkcije iz `parser.py`         |
| `vreme_pb2.py`         | generirano iz `vreme.proto` (sporočila)                     |
| `vreme_pb2_grpc.py`    | generirano iz `vreme.proto` (strežniški in odjemalčev nastavek) |
| `requirements.txt`     | potrebni Python paketi                                      |
 

## Priprava
 
V korenski mapi projekta, z aktivnim virtualnim okoljem:
 
```bash
source .venv/bin/activate
pip install -r parser/requirements.txt
```
 
Prevajanje `vreme.proto` v Python kodo ponovi ob vsaki spremembi `.proto`:
 
```bash
cd parser
python -m grpc_tools.protoc -I. --python_out=. --grpc_python_out=. vreme.proto
```
 
## 1. Samostojna uporaba
 
```bash
python parser/parser.py        # vse destinacije s seznama DESTINATIONS
python parser/parser.py Atene ATH Athens      # ena destinacija: ime, IATA, stran na Wikipediji
```
 
Nove destinacije se **dodajo** v obstoječi JSON (destinacija z isto IATA kodo se zamenja).
 
Stalne destinacije dodaš v seznam `DESTINATIONS` v `parser.py`:
 
```python
{"name": "Atene", "iata": "ATH", "wiki": "Athens"},
```
 
`wiki` je zadnji del naslova `https://en.wikipedia.org/wiki/...` (presledki so dovoljeni).
 
## 2. gRPC strežnik
 
```bash
cd parser
python vreme_streznik.py
```
 
Strežnik teče na vratih **50051**. Spletno aplikacijo (`ai_iskanje/server.js`)
zaženi v drugem terminalu.
 
### Storitev `VremenskaStoritev`
 
| RPC klic             | Tip                         | Kaj naredi                                                        |
|----------------------|-----------------------------|-------------------------------------------------------------------|
| `PridobiVreme`       | preprost                    | vreme za 12 mesecev; če destinacije ni v JSON, jo parser takoj prebere z Wikipedije |
| `SeznamDestinacij`   | preprost                    | destinacije, ki so že v JSON                                      |
| `NajboljsiMeseci`    | preprost                    | najlepši meseci (po oceni vremena), po želji z minimalno temperaturo |
| `OsveziDestinacije`  | pretakanje (server stream)  | ponovno prebere destinacije z Wikipedije in sproti pošilja napredek |
 
### Sporočila
 
- `Destinacija` – ime, IATA koda, stran na Wikipediji
- `MesecVreme` – mesec, temperatura, deževni dnevi, sončne ure, ocena vremena
- zahtevki in odgovori: `VremeZahtevek` / `VremeOdgovor`, `Prazno` / `SeznamOdgovor`,
  `NajboljsiZahtevek` / `NajboljsiOdgovor`, `OsveziZahtevek` / `Napredek` (tok)

### Ocena vremena (0–100)
 
Izračuna jo strežnik iz povprečne najvišje dnevne temperature in števila deževnih dni:
 
- začne pri 100;
- −4 točke za vsako stopinjo pod 24 °C ali nad 32 °C;
- −3 točke za vsak deževni dan nad 3.

## Prebrani podatki
 
| Ključ v JSON          | Pomen                                 |
|-----------------------|---------------------------------------|
| `temp_max_c`          | povprečna dnevna najvišja temperatura |
| `temp_mean_c`         | povprečna dnevna temperatura          |
| `temp_min_c`          | povprečna dnevna najnižja temperatura |
| `precipitation_mm`    | povprečne padavine (mm)               |
| `rainy_days`          | povprečno število deževnih dni        |
| `sunshine_hours`      | povprečne sončne ure v mesecu         |
| `humidity_pct`        | povprečna relativna vlažnost (%)      |
 
Nekatere strani nimajo vseh vrstic, zato ima lahko destinacija le del ključev.
Če strani s tabelo ni, parser vrne napako (npr. pri napačnem naslovu `wiki`).
 
## Oblika izhoda (`data/climate_data_parser.json`)
 
```json
{
  "destinations": [
    {
      "name": "Bali (Denpasar)",
      "iata": "DPS",
      "source_url": "https://en.wikipedia.org/wiki/Denpasar",
      "table_title": "Climate data for Denpasar ...",
      "climate": {
        "temp_max_c": { "monthly": { "Jan": 30.6, "...": "..." }, "year": 31.0 }
      }
    }
  ],
  "errors": []
}
```