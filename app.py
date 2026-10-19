import json
import os
import xml.etree.ElementTree as ET


class Destinacija:

    def __init__(self, id_, naziv, drzava, letalisce_iata, regija):
        self.id = id_
        self.naziv = naziv
        self.drzava = drzava
        self.letalisce_iata = letalisce_iata
        self.regija = regija


class VremenskiProfil:

    def __init__(
        self,
        id_,
        destinacija_id,
        datum_zajema,
        mesec,
        temp,
        dezevni_dnevi,
        ocena,
        opozorilo,
    ):
        self.id = id_
        self.destinacija_id = destinacija_id
        self.datum_zajema = datum_zajema
        self.mesec = mesec
        self.temp = float(temp)
        self.dezevni_dnevi = int(dezevni_dnevi)
        self.ocena = int(ocena)
        self.opozorilo = opozorilo if opozorilo else None


class Ponudba:

    def __init__(
        self,
        id_,
        destinacija_id,
        datum_odhoda,
        cena_let,
        cena_hotel,
        noci,
        opomba,
    ):
        self.id = id_
        self.destinacija_id = destinacija_id
        self.datum_odhoda = datum_odhoda
        self.cena_let = float(cena_let)
        self.cena_hotel = float(cena_hotel)
        self.noci = int(noci)
        self.skupna_cena = round(self.cena_let + self.cena_hotel, 2)
        self.opomba = opomba if opomba else None


def nalozi_podatke(): #branje in parsanje podatkov iz xml
    destinacije = {}
    drevo_dest = ET.parse("data/destinacije.xml")
    for el in drevo_dest.getroot().findall("destinacija"):
        d = Destinacija(
            el.attrib["id"],
            el.findtext("naziv"),
            el.findtext("drzava"),
            el.findtext("letalisceIata"),
            el.findtext("regija"),
        )
        destinacije[d.id] = d

    vremena = {}
    drevo_vreme = ET.parse("data/vremenski_profili.xml")
    for el in drevo_vreme.getroot().findall("vremenskiProfil"):
        v = VremenskiProfil(
            el.attrib["id"],
            el.attrib["destinacijaId"],
            el.findtext("datumZajema"),
            el.findtext("mesecIme"),
            el.findtext("povprecnaTemp"),
            el.findtext("dezevniDnevi"),
            el.findtext("vremeOcena"),
            el.findtext("opozorilo"),
        )
        vremena[v.destinacija_id] = v

    ponudbe = []
    drevo_ponudbe = ET.parse("data/ponudbe.xml")
    for el in drevo_ponudbe.getroot().findall("ponudba"):
        p = Ponudba(
            el.attrib["id"],
            el.attrib["destinacijaId"],
            el.findtext("datumOdhoda"),
            el.findtext("cenaLetaEur"),
            el.findtext("cenaHotelaEur"),
            el.findtext("steviloNoci"),
            el.findtext("opomba"),
        )
        ponudbe.append(p)

    return destinacije, vremena, ponudbe


def zdruzi_podatke(destinacije, vremena, ponudbe): #povezovanje podatkov preko id
    zdruzeni = []
    for ponudba in ponudbe:
        dest = destinacije.get(ponudba.destinacija_id)
        vreme = vremena.get(ponudba.destinacija_id)

        if dest and vreme:
            zapis = {
                "ponudbaId": ponudba.id,
                "destinacijaId": dest.id,
                "destinacija": dest.naziv,
                "drzava": dest.drzava,
                "letalisce": dest.letalisce_iata,
                "regija": dest.regija,
                "datumOdhoda": ponudba.datum_odhoda,
                "steviloNoci": ponudba.noci,
                "cenaLetaEur": ponudba.cena_let,
                "cenaHotelaEur": ponudba.cena_hotel,
                "skupnaCenaEur": ponudba.skupna_cena,
                "mesec": vreme.mesec,
                "povprecnaTemp": vreme.temp,
                "dezevniDnevi": vreme.dezevni_dnevi,
                "vremeOcena": vreme.ocena,
                "opozorilo": vreme.opozorilo,
                "opomba": ponudba.opomba,
            }
            zdruzeni.append(zapis)
    return zdruzeni


def filtriraj(
    podatki, min_vreme_ocena, max_cena, datum_po="2026-05-01"
):
    """Filter za sweet spot
    """
    filtrirano = []
    for p in podatki:
        if (
            p["vremeOcena"] >= min_vreme_ocena
            and p["skupnaCenaEur"] <= max_cena
            and p["datumOdhoda"] >= datum_po
        ):
            filtrirano.append(p)
    return filtrirano


def izpisi_tabelo(podatki):
    print("\n" + "=" * 92)
    print(
        f"{'ID':<7} | {'Destinacija':<14} | {'Datum odhoda':<12} | {'Ocena vremena':<13} | {'Cena let+hotel':<15} | {'Opomba':<15}"
    )
    print("-" * 92)
    for p in podatki:
        opomba_tekst = p["opomba"] if p["opomba"] else "/"
        print(
            f"{p['ponudbaId']:<7} | {p['destinacija'] + ' (' + p['drzava'] + ')':<14} | {p['datumOdhoda']:<12} | {str(p['vremeOcena']) + '/100':<13} | {str(p['skupnaCenaEur']) + ' €':<15} | {opomba_tekst:<15}"
        )
    print("=" * 92 + "\n")


def izvozi_json(podatki, pot="filtrirano.json"): #izvoz v json
    with open(pot, "w", encoding="utf-8") as f:
        json.dump(podatki, f, ensure_ascii=False, indent=2)
    print(f"{pot}")


def izvozi_xml(podatki, pot="filtrirano.xml"): #izvoz v nov xml
    koren = ET.Element("filtriranePonudbe")
    for item in podatki:
        p_el = ET.SubElement(
            koren,
            "priporocilo",
            id=item["ponudbaId"],
            destinacijaId=item["destinacijaId"],
        )

        for kljuc, vrednost in item.items():
            if kljuc in ("ponudbaId", "destinacijaId"):
                continue
            pod_el = ET.SubElement(p_el, kljuc)
            pod_el.text = "" if vrednost is None else str(vrednost)

    drevo = ET.ElementTree(koren)
    ET.indent(drevo, space="  ", level=0)
    drevo.write(pot, encoding="utf-8", xml_declaration=True)
    print(f"{pot}")


if __name__ == "__main__":
    destinacije, vremena, ponudbe = nalozi_podatke()
    vsi_zdruzeni = zdruzi_podatke(destinacije, vremena, ponudbe)

    print("Kakšno oceno vremena želite:")
    min_vreme_ocena = float(input())

    print("Kolikšna je maximalna cena:")
    max_cena = float(input())

    filtrirani_rezultati = filtriraj(
        vsi_zdruzeni, min_vreme_ocena, max_cena, datum_po="2026-05-01" #parametri za filtriranje
    )

    print(
        f"\nRezultati filtriranja"
    )
    izpisi_tabelo(filtrirani_rezultati)

    izvozi_json(filtrirani_rezultati, "filtrirano.json")
    izvozi_xml(filtrirani_rezultati, "filtrirano.xml")