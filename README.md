# BestTimeTravel
Best Time Travel, popotnikom identificira optimalno časovno okno za potovanje na izbrano destinacijo. Sistem združuje analizo vremenskih pogojev in celotnih stroškov (let + namestitev) ter poišče t.i. ramensko sezono (*shoulder season*), ko je vreme še odlično, cene pa so občutno nižje kot v vrhuncu sezone.

## Struktura projekta
```text
.
├── app.py
├── data/
│   ├── destinacije.xml
│   ├── vremenski_profili.xml
│   └── ponudbe.xml
├── filtrirano.json
├── filtrirano.xml
└── README.md
```


## Podatkovni model in XML entitete
V mapi data/ se nahajajo tri med seboj povezane XML datoteke (vsaka vsebuje 10 zapisov):
- destinacije.xml (Glavna entiteta): 
    - Vsebuje kraje, države, IATA kode letališč in regije. 
    - Primarni identifikator: atribut id (npr. DEST01). 
- vremenski_profili.xml (Podnebni podatki):
    - Vsebuje analizo vremenskih pogojev po mesecih (temperature, deževni dnevi, ocena vremena od 0 do 100).
    - Datumsko polje: <datumZajema> v formatu YYYY-MM-DD. 
    - Manjkajoči/prazni podatki: prazne značke <opozorilo></opozorilo> pri destinacijah brez posebnosti.
    - Povezava: atribut destinacijaId, ki se sklicuje na id v destinacije.xml.
- ponudbe.xml (Cenovni podatki):
    - Vsebuje cene letov in hotelov v EUR ter število nočitev.
    - Datumsko polje: <datumOdhoda> v formatu YYYY-MM-DD.
    - Manjkajoči/prazni podatki: neobvezne/prazne opombe <opomba></opomba>.
    - Povezava: atribut destinacijaId, ki se sklicuje na id v destinacije.xml.
    
## Delovanje aplikacije
Aplikacija je napisana v jeziku Python 3 (brez zunanjih odvisnosti, uporablja vgrajeni knjižnici xml.etree.ElementTree in json) in izvaja naslednje korake:
- Branje in deserializacija: Naloži vse tri XML datoteke in pretvori XML elemente v Python objekte (Destinacija, VremenskiProfil, Ponudba).
- Povezovanje podatkov: Združi podatke prek atributa destinacijaId v enovite zapise.
- Filtriranje ("Sweet Spot" kriterij): Vpraša za user imput
    - Ocena vremena $\ge 85 / 100$ (ugodno, sončno vreme),
    - Skupna cena leta in hotela $\le 650\text{ EUR}$,
    - Datum odhoda po 2026-05-01.
- Izpis v konzolo: Filtrirane rezultate formatira in izpiše v obliki pregledne tabele.
- Izvoz podatkov: Shrani filtrirane rezultate v strukturirano datoteko filtrirano.json.Shrani filtrirane rezultate v novo strukturirano datoteko filtrirano.xml.


## Navodila za zagon
Za zagon potrebujete le nameščen Python 3.

V korenski mapi projekta zaženite:

### macOS / Linux:
python3 app.py

### Windows:
python app.py


## Primer izpisa v konzoli

```text
Rezultati filtriranja
============================================================================================
ID      | Destinacija    | Datum odhoda | Ocena vremena | Cena let+hotel  | Opomba         
--------------------------------------------------------------------------------------------
PON02   | Algarve (Portugalska) | 2026-06-08   | 95/100        | 610.0 €         | /              
PON03   | Kreta (Grcija) | 2026-09-10   | 90/100        | 510.0 €         | Zajtrk vkljucen
PON06   | Krf (Grcija)   | 2026-05-20   | 86/100        | 400.0 €         | Last minute cena
PON07   | Majorka (Spanija) | 2026-06-02   | 94/100        | 635.0 €         | /              
PON09   | Dubrovnik (Hrvaska) | 2026-05-25   | 85/100        | 435.0 €         | /              
============================================================================================

filtrirano.json
filtrirano.xml
```

Po zagonu se v korenski mapi ustvarita:
- filtrirano.json: Seznam JSON objektov z vsemi združenimi atributi filtriranih ponudb.
- filtrirano.xml: XML dokument s korenskim elementom <filtriranePonudbe> in podznačkami <priporocilo>.
