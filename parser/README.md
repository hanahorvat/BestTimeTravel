# Parser podnebnih podatkov

Razčlenjevalnik prebere tabele **"Climate data for ..."** z angleške Wikipedije
za izbrane destinacije in jih shrani v `data/climate_data_parser.json`.
Podatki služijo klimatskemu modulu, ki določi mesece z ugodnim vremenom.

## Zagon

```bash
pip install -r parser/requirements.txt
python parser/parser.py
```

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

## Vhodni podatki

V `parser.py` dopolni seznam `DESTINATIONS`:

```python
{"name": "Atene", "iata": "ATH", "wiki": "Athens"},
```

`wiki` je zadnji del URL-ja za `https://en.wikipedia.org/wiki/`.

## Oblika izhoda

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
