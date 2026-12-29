import { describe, expect, it } from "vitest";
import {
  chiaveIndirizzo,
  normalizzaTesto,
  scomponiIndirizzo,
  soggettiDalFormulario,
  descriviEsitoRegistrazione,
  chiaveConducente,
  scomponiConducente,
  dettagliDalFormulario,
  soggettiPerRuolo,
  registraAnagraficheFormulario,
  esitoVuoto,
  registraDettagliSoggetto,
} from "@/lib/anagraficaAutoRegistrazione";
import { vi, beforeEach } from "vitest";

/** Finto database in memoria: nessuna chiamata al backend reale. */
const db = vi.hoisted(() => ({ tabelle: {} as Record<string, any[]>, inseriti: [] as { tabella: string; riga: any }[], rpc: [] as any[] }));
vi.mock("@/lib/supabaseClient", () => {
  const query = (tabella: string) => {
    const filtri: ((r: any) => boolean)[] = [];
    let intervallo: [number, number] | null = null;
    const q: any = {
      select: () => q,
      order: () => q,
      limit: () => q,
      eq: (c: string, v: any) => (filtri.push((r) => r[c] === v), q),
      ilike: (c: string, v: string) => (filtri.push((r) => String(r[c] ?? "").toLowerCase() === v.toLowerCase()), q),
      or: (espr: string) => {
        const coppie = espr.split(",").map((p) => p.split(".eq."));
        filtri.push((r) => coppie.some(([c, v]) => r[c] === v));
        return q;
      },
      range: (da: number, a: number) => ((intervallo = [da, a]), q),
      insert: (riga: any) => {
        const nuova = { id: `n${db.inseriti.length + 1}`, ...riga };
        (db.tabelle[tabella] ||= []).push(nuova);
        db.inseriti.push({ tabella, riga });
        return Promise.resolve({ error: null });
      },
      then: (ok: any, ko: any) => {
        let righe = (db.tabelle[tabella] || []).filter((r) => filtri.every((f) => f(r)));
        if (intervallo) righe = righe.slice(intervallo[0], intervallo[1] + 1);
        return Promise.resolve({ data: righe, error: null }).then(ok, ko);
      },
    };
    return q;
  };
  return {
    supabase: {
      from: query,
      rpc: (nome: string, args: any) => {
        db.rpc.push({ nome, args });
        const riga = { id: `az${db.rpc.length}`, ragione_sociale: args.p_ragione_sociale, codice_fiscale: args.p_codice_fiscale, partita_iva: args.p_partita_iva };
        (db.tabelle.anagrafica_aziende_mp ||= []).push(riga);
        return Promise.resolve({ data: { azienda_id: riga.id, contatto_id: "c1" }, error: null });
      },
    },
  };
});

describe("registrazione automatica in anagrafica", () => {
  it("scompone l'indirizzo scritto nei formulari", () => {
    expect(scomponiIndirizzo("VIA RIVAROSSA 12 - 10071 BORGARO TORINESE (TO)")).toEqual({
      via: "VIA RIVAROSSA 12",
      cap: "10071",
      comune: "BORGARO TORINESE",
      provincia: "TO",
    });
  });

  it("gestisce l'indirizzo senza parentesi sulla provincia", () => {
    expect(scomponiIndirizzo("Via Roma 10, 10100 Torino TO")).toEqual({
      via: "Via Roma 10",
      cap: "10100",
      comune: "Torino",
      provincia: "TO",
    });
  });

  it("non perde l'indirizzo quando manca il CAP", () => {
    expect(scomponiIndirizzo("Strada Provinciale 5").via).toBe("Strada Provinciale 5");
  });

  it("riconosce come uguali due indirizzi scritti in modo diverso", () => {
    const a = chiaveIndirizzo({ indirizzo: "Via Roma, 10", cap: "10100", comune: "Torino", provincia: "TO" });
    const b = chiaveIndirizzo({ indirizzo: "VIA ROMA 10", cap: "10100", citta: "TORINO", provincia: "to" });
    expect(a).toBe(b);
  });

  it("ignora spazi e punteggiatura nel confronto dei codici fiscali", () => {
    expect(normalizzaTesto(" 123 477.70013 ")).toBe("12347770013");
  });

  it("estrae i soggetti compilati senza ripetere la stessa azienda", () => {
    const soggetti = soggettiDalFormulario({
      produttoreDenominazione: "Multyproget srl",
      produttoreCF: "12347770013",
      produttoreUnitaLocale: "VIA RIVAROSSA 12 - 10071 BORGARO TORINESE (TO)",
      destinatarioDenominazione: "Fermet spa",
      destinatarioCF: "00112233445",
      destinatarioUnitaLocale: "VIA INDUSTRIA 4 - 10040 LEINI (TO)",
      trasportatoreDenominazione: "Multyproget srl",
      trasportatoreCF: "12347770013",
      intermediarioDenominazione: "",
    });
    expect(soggetti.map((s) => s.ruolo)).toEqual(["PRODUTTORE", "DESTINATARIO"]);
  });

  it("non considera i soggetti senza denominazione", () => {
    expect(soggettiDalFormulario({ produttoreDenominazione: "   " })).toHaveLength(0);
  });

  it("descrive l'esito solo quando qualcosa è stato registrato", () => {
    expect(descriviEsitoRegistrazione(esitoVuoto())).toBe("");
    expect(
      descriviEsitoRegistrazione({ ...esitoVuoto(), aziendeCreate: ["Fermet spa"] }),
    ).toContain("Fermet spa");
  });
});

describe("registrazione automatica di cantieri, targhe, autisti e autorizzazioni", () => {
  const formulario = {
    produttoreDenominazione: "Multy Proget S.r.l.",
    produttoreCF: "12347770013",
    cantiereIndirizzo: "CORSO LECCE 122",
    cantiereComune: "Torino",
    cantiereProvincia: "to",
    cantiereCAP: "10143",
    destinatarioDenominazione: "Fermet spa",
    destinatarioCF: "00112233445",
    destinatarioNumeroAut: "59/2022",
    destinatarioTipoAut: "AUA",
    destinatarioDataAut: "03/02/2022",
    trasportatoreDenominazione: "Multy Proget S.r.l.",
    trasportatoreCF: "12347770013",
    trasportatoreNomeAutista: "Jasmin Hadovic",
    targaAutomezzo: "fl 778 mb",
    targaRimorchio: "",
  };

  beforeEach(() => {
    db.inseriti.length = 0;
    db.rpc.length = 0;
    db.tabelle = {
      anagrafica_aziende_mp: [
        { id: "multy", ragione_sociale: "MULTY PROGET S.R.L.", partita_iva: "12347770013", indirizzo: "VIA PISCINA 1", citta: "PISCINA" },
        { id: "fermet", ragione_sociale: "FERMET SPA", partita_iva: "00112233445" },
      ],
      cliente_conducenti: [{ id: "c1", cliente_id: "multy", cognome: "HADOVIC", nome: "JASMIN" }],
      cliente_targhe: [],
      cliente_cantieri: [],
      cliente_autorizzazioni: [],
      cliente_unita_locali: [],
    };
  });

  it("riconosce lo stesso autista scritto in ordine diverso", () => {
    expect(chiaveConducente("Jasmin Hadovic")).toBe(chiaveConducente("HADOVIC  JASMIN"));
    expect(scomponiConducente("della casa santa eros")).toEqual({ cognome: "DELLA CASA SANTA", nome: "EROS" });
  });

  it("tiene il trasportatore anche quando è la stessa azienda del produttore", () => {
    expect(soggettiPerRuolo(formulario).map((s) => s.ruolo)).toEqual(["PRODUTTORE", "DESTINATARIO", "TRASPORTATORE"]);
    expect(dettagliDalFormulario(formulario).targhe).toEqual(["FL 778 MB"]);
  });

  it("salva cantiere, targa e autorizzazione nuovi senza ricreare aziende e autisti già presenti", async () => {
    const esito = await registraAnagraficheFormulario(formulario);
    expect(esito.errori).toEqual([]);
    expect(db.rpc).toHaveLength(0);
    expect(esito.conducentiCreati).toEqual([]);
    expect(db.inseriti.map((x) => x.tabella).sort()).toEqual(["cliente_autorizzazioni", "cliente_cantieri", "cliente_targhe"]);
    const cantiere = db.inseriti.find((x) => x.tabella === "cliente_cantieri")!.riga;
    expect(cantiere).toMatchObject({ cliente_id: "multy", indirizzo: "CORSO LECCE 122", comune: "Torino", provincia: "TO", note: "CAP 10143" });
    const aut = db.inseriti.find((x) => x.tabella === "cliente_autorizzazioni")!.riga;
    expect(aut).toMatchObject({ cliente_id: "fermet", numero_autorizzazione: "59/2022", tipo: "DESTINATARIO", data_inizio: "2022-02-03" });
  });

  it("non crea doppioni salvando due volte lo stesso formulario", async () => {
    await registraAnagraficheFormulario(formulario);
    const prima = db.inseriti.length;
    const esito = await registraAnagraficheFormulario(formulario);
    expect(db.inseriti.length).toBe(prima);
    expect(esito).toEqual(esitoVuoto());
  });

  it("salva il cantiere della scheda separatamente dall'indirizzo aziendale e senza doppioni", async () => {
    const azienda = { id: "multy", ragione_sociale: "Multy" };
    const dettagli = { cantiere: { indirizzo: "Via Roma 10", comune: "Torino", provincia: "TO", cap: "10100" } };
    await registraDettagliSoggetto(azienda, "tenant-multy", dettagli);
    await registraDettagliSoggetto(azienda, "tenant-multy", dettagli);
    expect(db.inseriti).toHaveLength(1);
    expect(db.inseriti[0]).toMatchObject({ tabella: "cliente_cantieri", riga: { cliente_id: "multy", tenant_id: "tenant-multy", indirizzo: "Via Roma 10", note: "CAP 10100" } });
    expect(db.tabelle.anagrafica_aziende_mp[0].indirizzo).toBe("VIA PISCINA 1");
  });

  it("conserva il tipo ufficiale e la data dell'autorizzazione inserita dalla scheda", async () => {
    await registraDettagliSoggetto({ id: "fermet", ragione_sociale: "Fermet" }, "tenant-niyol", {
      autorizzazione: { ruolo: "DESTINATARIO", numero: "59/2022", tipo: "Autorizzazione Integrata Ambientale", data: "2022-02-03" },
    });
    expect(db.inseriti[0]).toMatchObject({ tabella: "cliente_autorizzazioni", riga: { cliente_id: "fermet", tenant_id: "tenant-niyol", tipo: "DESTINATARIO", ente_rilascio: "Autorizzazione Integrata Ambientale", data_inizio: "2022-02-03" } });
  });

  it("registra azienda e autista scritti a mano per la prima volta", async () => {
    const esito = await registraAnagraficheFormulario({
      trasportatoreDenominazione: "Trasporti Nuovi srl",
      trasportatoreCF: "09988776655",
      conducenteNomeCognome: "Rossi Mario",
      targaAutomezzo: "AB123CD",
    });
    expect(esito.aziendeCreate).toEqual(["Trasporti Nuovi srl"]);
    expect(db.rpc[0].args).toMatchObject({ p_partita_iva: "09988776655", p_categoria: "TRASPORTATORE" });
    expect(esito.targheCreate).toEqual(["AB123CD"]);
    expect(esito.conducentiCreati).toEqual(["ROSSI MARIO"]);
  });
});
