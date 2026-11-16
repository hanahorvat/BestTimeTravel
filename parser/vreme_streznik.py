""" gRPC strežnik v Pythonu (vremenska storitev) """
import json
import threading
import time
import urllib.parse
from concurrent import futures
import grpc
import vreme_pb2
import vreme_pb2_grpc
from parser import MONTHS, OUTPUT_FILE, save, scrape_destination

NASLOV = "[::]:50051"
zaklep = threading.Lock()  # da dva hkratna zahtevka ne pišeta v JSON istočasno

#-------------------------------------------obdelava podatkov
def preberi_podnebje():
    if not OUTPUT_FILE.exists():
        return []
    return json.loads(OUTPUT_FILE.read_text(encoding="utf-8")).get("destinations", [])

def oceni_vreme(temp, dezevni_dnevi):
    ocena = 100
    if temp < 24:
        ocena -= (24 - temp) * 4
    if temp > 32:
        ocena -= (temp - 32) * 4
    if dezevni_dnevi is not None and dezevni_dnevi > 3:
        ocena -= (dezevni_dnevi - 3) * 3
    return max(0, round(ocena))

def mesecna_vrednost(climate, kljuc, mesec):
    """prebere vrednost iz tabele parserja"""
    return climate.get(kljuc, {}).get("monthly", {}).get(mesec)

def meseci_iz_klime(climate):
    meseci = []
    for i, m in enumerate(MONTHS):
        temp = mesecna_vrednost(climate, "temp_max_c", m)
        if temp is None:
            temp = mesecna_vrednost(climate, "temp_mean_c", m)
        dez = mesecna_vrednost(climate, "rainy_days", m)
        sonce = mesecna_vrednost(climate, "sunshine_hours", m)
        if temp is None:
            meseci.append({"mesec": i + 1, "imaPodatek": False})
        else:
            meseci.append({
                "mesec": i + 1,
                "imaPodatek": True,
                "temp": temp,
                "dezevniDnevi": dez if dez is not None else 0,
                "soncneUre": sonce if sonce is not None else 0,
                "vremeOcena": oceni_vreme(temp, dez),
            })
    return meseci

def najlepsi_meseci(meseci, min_temp=None, stevilo=3):
    """Meseci s podatki, ki ustrezajo min. temperaturi, urejeni od najlepšega."""
    ustrezni = [m for m in meseci if m["imaPodatek"] and (min_temp is None or m["temp"] >= min_temp)]
    ustrezni.sort(key=lambda m: (-m["vremeOcena"], -m["temp"]))
    return ustrezni[:stevilo]

def najdi_ali_preberi(ime, iata, wiki):
    """Destinacija iz JSON; če je ni, jo parser.py takoj prebere z Wikipedije in shrani."""
    for zapis in preberi_podnebje():
        if zapis["iata"] == iata:
            return zapis, "iz shranjenih podatkov"
    try:
        zapis = scrape_destination({"name": ime, "iata": iata, "wiki": wiki or ime})
        with zaklep:
            save([zapis], [])
        return zapis, "prebrano z Wikipedije"
    except Exception as napaka:
        return None, f"Parser na strani '{wiki or ime}' ni našel podnebne tabele ({napaka})"


def wiki_iz_vira(url):
    """/mesto'"""
    return urllib.parse.unquote(url.rsplit("/", 1)[-1]).replace("_", " ")


#-----------------------------------------------------gRPC

class VremenskaStoritev(vreme_pb2_grpc.VremenskaStoritevServicer):

    # RPC
    def PridobiVreme(self, request, context):
        d = request.destinacija
        zapis, sporocilo = najdi_ali_preberi(d.ime, d.iata.upper(), d.wiki)
        print(f"PridobiVreme {d.ime} ({d.iata}): {sporocilo}")
        if zapis is None:
            return vreme_pb2.VremeOdgovor(najdeno=False, sporocilo=sporocilo)
        return vreme_pb2.VremeOdgovor(
            najdeno=True,
            sporocilo=sporocilo,
            vir=zapis.get("source_url", ""),
            meseci=[vreme_pb2.MesecVreme(**m) for m in meseci_iz_klime(zapis["climate"])],
        )

    # RPC
    def SeznamDestinacij(self, request, context):
        destinacije = [
            vreme_pb2.ZnanaDestinacija(ime=z["name"], iata=z["iata"], vir=z.get("source_url", ""))
            for z in preberi_podnebje()
        ]
        return vreme_pb2.SeznamOdgovor(destinacije=destinacije)

    #RPC
    def NajboljsiMeseci(self, request, context):
        d = request.destinacija
        zapis, sporocilo = najdi_ali_preberi(d.ime, d.iata.upper(), d.wiki)
        if zapis is None:
            context.abort(grpc.StatusCode.NOT_FOUND, sporocilo)
        min_temp = request.minTemp if request.imaMinTemp else None
        meseci = najlepsi_meseci(meseci_iz_klime(zapis["climate"]), min_temp, request.stevilo or 3)
        return vreme_pb2.NajboljsiOdgovor(meseci=[vreme_pb2.MesecVreme(**m) for m in meseci])

    # pretakanje na strani strežnika: za vsako destinacijo takoj pošljemo napredek
    def OsveziDestinacije(self, request, context):
        seznam = [{"name": d.ime, "iata": d.iata.upper(), "wiki": d.wiki or d.ime} for d in request.destinacije]
        if not seznam:  # brez seznama osvežimo vse že znane destinacije
            seznam = [{"name": z["name"], "iata": z["iata"], "wiki": wiki_iz_vira(z["source_url"])}
                      for z in preberi_podnebje()]

        for i, dest in enumerate(seznam, start=1):
            if not context.is_active():  # odjemalec je prekinil povezavo
                return
            try:
                zapis = scrape_destination(dest)
                with zaklep:
                    save([zapis], [])
                uspeh, sporocilo = True, ", ".join(zapis["climate"].keys())
            except Exception as napaka:
                uspeh, sporocilo = False, str(napaka)
            print(f"OsveziDestinacije {i}/{len(seznam)} {dest['name']}: {'OK' if uspeh else 'NAPAKA'}")
            yield vreme_pb2.Napredek(zaporednaSt=i, skupaj=len(seznam), ime=dest["name"],
                                     iata=dest["iata"], uspeh=uspeh, sporocilo=sporocilo)
            if i < len(seznam):
                time.sleep(1)  # vljudnost do Wikipedije


# ------------------------------------------------------------------ zagon

def zazeni():
    streznik = grpc.server(futures.ThreadPoolExecutor(max_workers=10))
    vreme_pb2_grpc.add_VremenskaStoritevServicer_to_server(VremenskaStoritev(), streznik)
    streznik.add_insecure_port(NASLOV)
    streznik.start()
    print("Vremenski gRPC strežnik (Python) teče na " + NASLOV)
    streznik.wait_for_termination()


if __name__ == "__main__":
    zazeni()