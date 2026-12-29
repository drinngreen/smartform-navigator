import { supabase } from "@/lib/supabaseClient";
import { ANAGRAFICA_TENANT_ID, upsertSoggetto } from "@/lib/anagraficaSync";
import { leggiPagineComplete } from "@/lib/leggiPagineComplete";

/**
 * Registrazione automatica in anagrafica dei soggetti e delle sedi operative
 * scritti a mano nel formulario.
 *
 * Regole:
 * - non crea mai doppioni: prima cerca per codice fiscale / partita IVA, poi
 *   per denominazione normalizzata;
 * - se l'azienda esiste già e l'indirizzo usato nel formulario è diverso dalla
 *   sede legale e da tutte le sedi già registrate, salva una nuova sede
 *   operativa (unità locale);
 * - non tocca registro, giacenze, cernite o dati storici.
 */

export interface SoggettoFormulario {
  ruolo: "PRODUTTORE" | "DESTINATARIO" | "TRASPORTATORE" | "INTERMEDIARIO";
  denominazione: string;
  identificativo: string;
  indirizzo: string;
}

export interface IndirizzoScomposto {
  via: string;
  cap: string;
  comune: string;
  provincia: string;
}

/** Confronto tollerante a spazi, punteggiatura e maiuscole. */
export const normalizzaTesto = (v: unknown) =>
  String(v ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");

/**
 * Scompone l'indirizzo così come viene scritto nei formulari:
 * "VIA ROMA 10 - 10100 TORINO (TO)" oppure "VIA ROMA 10, 10100 TORINO TO".
 */
export function scomponiIndirizzo(valore: string): IndirizzoScomposto {
  const testo = String(valore ?? "").trim();
  if (!testo) return { via: "", cap: "", comune: "", provincia: "" };

  const provinciaMatch = testo.match(/\(([A-Za-z]{2})\)\s*$/);
  let resto = provinciaMatch ? testo.slice(0, provinciaMatch.index).trim() : testo;
  let provincia = provinciaMatch ? provinciaMatch[1].toUpperCase() : "";

  if (!provincia) {
    const codaProvincia = resto.match(/[\s,]([A-Za-z]{2})\s*$/);
    if (codaProvincia) {
      provincia = codaProvincia[1].toUpperCase();
      resto = resto.slice(0, codaProvincia.index).trim();
    }
  }

  const capMatch = resto.match(/\b(\d{5})\b/);
  const cap = capMatch ? capMatch[1] : "";

  let via = resto;
  let comune = "";
  if (capMatch) {
    via = resto.slice(0, capMatch.index).trim();
    comune = resto.slice((capMatch.index ?? 0) + 5).trim();
  }

  via = via.replace(/[\s,;-]+$/, "").trim();
  comune = comune.replace(/^[\s,;-]+/, "").replace(/[\s,;-]+$/, "").trim();

  return { via, cap, comune, provincia };
}

/** Chiave di confronto di un indirizzo completo. */
export const chiaveIndirizzo = (parti: {
  indirizzo?: string | null;
  cap?: string | null;
  comune?: string | null;
  citta?: string | null;
  provincia?: string | null;
}) =>
  normalizzaTesto(
    [parti.indirizzo, parti.cap, parti.comune ?? parti.citta, parti.provincia].filter(Boolean).join(" "),
  );

/** Estrae dal formulario i soggetti da registrare (solo quelli con denominazione). */
export function soggettiDalFormulario(d: Record<string, any>): SoggettoFormulario[] {
  const candidati: SoggettoFormulario[] = [
    {
      ruolo: "PRODUTTORE",
      denominazione: String(d.produttoreDenominazione ?? "").trim(),
      identificativo: String(d.produttoreCF ?? "").trim(),
      indirizzo: String(d.produttoreUnitaLocale ?? "").trim(),
    },
    {
      ruolo: "DESTINATARIO",
      denominazione: String(d.destinatarioDenominazione ?? "").trim(),
      identificativo: String(d.destinatarioCF ?? "").trim(),
      indirizzo: String(d.destinatarioUnitaLocale ?? "").trim(),
    },
    {
      ruolo: "TRASPORTATORE",
      denominazione: String(d.trasportatoreDenominazione ?? "").trim(),
      identificativo: String(d.trasportatoreCF ?? "").trim(),
      indirizzo: String(d.trasportatoreSituatoIn ?? "").trim(),
    },
    {
      ruolo: "INTERMEDIARIO",
      denominazione: String(d.intermediarioDenominazione ?? "").trim(),
      identificativo: String(d.intermediarioCF ?? "").trim(),
      indirizzo: "",
    },
  ];

  const visti = new Set<string>();
  return candidati.filter((s) => {
    if (!s.denominazione) return false;
    const chiave = normalizzaTesto(s.identificativo) || normalizzaTesto(s.denominazione);
    if (visti.has(chiave)) return false;
    visti.add(chiave);
    return true;
  });
}

export interface EsitoRegistrazione {
  aziendeCreate: string[];
  sediCreate: string[];
  cantieriCreati: string[];
  targheCreate: string[];
  conducentiCreati: string[];
  autorizzazioniCreate: string[];
  errori: string[];
}

export const esitoVuoto = (): EsitoRegistrazione => ({
  aziendeCreate: [],
  sediCreate: [],
  cantieriCreati: [],
  targheCreate: [],
  conducentiCreati: [],
  autorizzazioniCreate: [],
  errori: [],
});

type Ruolo = SoggettoFormulario["ruolo"];

/** Tutti i soggetti compilati, uno per ruolo, senza togliere le aziende ripetute. */
export function soggettiPerRuolo(d: Record<string, any>): SoggettoFormulario[] {
  const t = (v: unknown) => String(v ?? "").trim();
  const tutti: SoggettoFormulario[] = [
    { ruolo: "PRODUTTORE", denominazione: t(d.produttoreDenominazione), identificativo: t(d.produttoreCF), indirizzo: t(d.produttoreUnitaLocale) },
    { ruolo: "DESTINATARIO", denominazione: t(d.destinatarioDenominazione), identificativo: t(d.destinatarioCF), indirizzo: t(d.destinatarioUnitaLocale) },
    { ruolo: "TRASPORTATORE", denominazione: t(d.trasportatoreDenominazione), identificativo: t(d.trasportatoreCF), indirizzo: t(d.trasportatoreSituatoIn) },
    { ruolo: "INTERMEDIARIO", denominazione: t(d.intermediarioDenominazione), identificativo: t(d.intermediarioCF), indirizzo: "" },
  ];
  return tutti.filter((s) => s.denominazione);
}

/**
 * Chiave di confronto di un autista: stesse parole in qualsiasi ordine
 * ("HADOVIC JASMIN" e "Jasmin Hadovic" sono la stessa persona).
 */
export const chiaveConducente = (nome: unknown) =>
  String(nome ?? "")
    .toUpperCase()
    .split(/[^0-9A-ZÀ-Ü']+/)
    .map((p) => p.replace(/'/g, ""))
    .filter(Boolean)
    .sort()
    .join(" ");

/** Cognome e nome come sono salvati in anagrafica: l'ultima parola è il nome. */
export function scomponiConducente(valore: string): { cognome: string; nome: string } {
  const parole = String(valore ?? "").trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (parole.length <= 1) return { cognome: parole[0] ?? "", nome: "" };
  return { cognome: parole.slice(0, -1).join(" "), nome: parole[parole.length - 1] };
}

/** Targa senza spazi né trattini, in maiuscolo. */
export const normalizzaTarga = (v: unknown) => normalizzaTesto(v);

/** Data ISO da "2026-12-17" oppure "17/12/2026"; stringa vuota se non è una data. */
export function dataIso(valore: unknown): string {
  const testo = String(valore ?? "").trim();
  const iso = testo.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const it = testo.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);
  if (it) return `${it[3]}-${it[2].padStart(2, "0")}-${it[1].padStart(2, "0")}`;
  return "";
}

export interface DettagliFormulario {
  cantiere: { indirizzo: string; comune: string; provincia: string; cap: string } | null;
  targhe: string[];
  conducente: string;
  autorizzazioni: { ruolo: Ruolo; numero: string; tipo: string; data: string }[];
}

/** Cantiere, targhe, autista e autorizzazioni scritti nel formulario. */
export function dettagliDalFormulario(d: Record<string, any>): DettagliFormulario {
  const t = (v: unknown) => String(v ?? "").trim();
  const indirizzo = t(d.cantiereIndirizzo);
  const targhe = Array.from(
    new Set([t(d.targaAutomezzo), t(d.targaRimorchio)].map((x) => x.toUpperCase()).filter((x) => normalizzaTarga(x).length >= 5)),
  );
  const autorizzazioni = [
    { ruolo: "PRODUTTORE" as Ruolo, numero: t(d.produttoreNumeroAut), tipo: t(d.produttoreTipoAut), data: dataIso(d.produttoreDataAut) },
    { ruolo: "DESTINATARIO" as Ruolo, numero: t(d.destinatarioNumeroAut), tipo: t(d.destinatarioTipoAut), data: dataIso(d.destinatarioDataAut) },
    { ruolo: "TRASPORTATORE" as Ruolo, numero: t(d.trasportatoreNumeroAlbo), tipo: "", data: dataIso(d.trasportatoreDataAlbo) },
    { ruolo: "INTERMEDIARIO" as Ruolo, numero: t(d.intermediarioNumeroAlbo), tipo: "", data: "" },
  ].filter((a) => normalizzaTesto(a.numero).length >= 2);
  return {
    cantiere: indirizzo
      ? { indirizzo, comune: t(d.cantiereComune), provincia: t(d.cantiereProvincia).toUpperCase(), cap: t(d.cantiereCAP) }
      : null,
    targhe,
    conducente: t(d.trasportatoreNomeAutista) || t(d.conducenteNomeCognome),
    autorizzazioni,
  };
}

/** Legge tutte le righe di una tabella di dettaglio per un'azienda, senza fermarsi alla prima pagina. */
const righeAzienda = (tabella: string, colonne: string, aziendaId: string) =>
  leggiPagineComplete<any>((da, a) =>
    (supabase.from(tabella as any) as any).select(colonne).eq("cliente_id", aziendaId).order("id").range(da, a),
  );

async function registraCantiere(azienda: any, c: NonNullable<DettagliFormulario["cantiere"]>, tenantId: string, esito: EsitoRegistrazione) {
  const chiave = normalizzaTesto([c.indirizzo, c.comune].join(" "));
  // Il cantiere che coincide con la sede dell'azienda non è un cantiere.
  if (chiave === normalizzaTesto([azienda.indirizzo, azienda.citta].join(" "))) return;
  const esistenti = await righeAzienda("cliente_cantieri", "id,indirizzo,comune", azienda.id);
  if (esistenti.some((r) => normalizzaTesto([r.indirizzo, r.comune].join(" ")) === chiave)) return;
  const etichetta = [c.indirizzo, c.comune].filter(Boolean).join(", ");
  const { error } = await supabase.from("cliente_cantieri").insert({
    cliente_id: azienda.id,
    tenant_id: tenantId,
    denominazione: etichetta,
    indirizzo: c.indirizzo,
    comune: c.comune || null,
    provincia: c.provincia || null,
    note: /^\d{5}$/.test(c.cap) ? `CAP ${c.cap}` : null,
    attivo: true,
  } as any);
  if (error) return void esito.errori.push(`Cantiere ${etichetta}: ${error.message}`);
  esito.cantieriCreati.push(`${azienda.ragione_sociale} — ${etichetta}`);
}

async function registraTargheEConducente(azienda: any, det: DettagliFormulario, tenantId: string, esito: EsitoRegistrazione) {
  if (det.targhe.length) {
    const esistenti = await righeAzienda("cliente_targhe", "id,targa", azienda.id);
    const presenti = new Set(esistenti.map((r) => normalizzaTarga(r.targa)));
    for (const [i, targa] of det.targhe.entries()) {
      if (presenti.has(normalizzaTarga(targa))) continue;
      const { error } = await supabase.from("cliente_targhe").insert({
        cliente_id: azienda.id,
        tenant_id: tenantId,
        targa,
        // Solo la motrice porta con sé l'autista abituale, non il rimorchio.
        conducente_default: i === 0 && det.conducente ? det.conducente.toUpperCase() : null,
      } as any);
      if (error) esito.errori.push(`Targa ${targa}: ${error.message}`);
      else esito.targheCreate.push(targa);
    }
  }
  const chiave = chiaveConducente(det.conducente);
  if (!chiave) return;
  const esistenti = await righeAzienda("cliente_conducenti", "id,cognome,nome", azienda.id);
  if (esistenti.some((r) => chiaveConducente(`${r.cognome ?? ""} ${r.nome ?? ""}`) === chiave)) return;
  const { cognome, nome } = scomponiConducente(det.conducente);
  const { error } = await supabase.from("cliente_conducenti").insert({
    cliente_id: azienda.id,
    tenant_id: tenantId,
    cognome,
    nome: nome || null,
  } as any);
  if (error) esito.errori.push(`Autista ${det.conducente}: ${error.message}`);
  else esito.conducentiCreati.push(det.conducente.toUpperCase());
}

async function registraAutorizzazione(azienda: any, a: DettagliFormulario["autorizzazioni"][number], tenantId: string, esito: EsitoRegistrazione) {
  const esistenti = await righeAzienda("cliente_autorizzazioni", "id,numero_autorizzazione", azienda.id);
  const chiave = normalizzaTesto(a.numero);
  if (esistenti.some((r) => normalizzaTesto(r.numero_autorizzazione) === chiave)) return;
  const { error } = await supabase.from("cliente_autorizzazioni").insert({
    cliente_id: azienda.id,
    tenant_id: tenantId,
    numero_autorizzazione: a.numero,
    tipo: a.ruolo,
    ente_rilascio: a.tipo || null,
    data_inizio: a.data || null,
  } as any);
  if (error) esito.errori.push(`Autorizzazione ${a.numero}: ${error.message}`);
  else esito.autorizzazioniCreate.push(`${azienda.ragione_sociale} n. ${a.numero}`);
}

/** Salva i dettagli inseriti nella scheda senza confondere cantiere e sede legale. */
export async function registraDettagliSoggetto(azienda: { id: string; ragione_sociale: string }, tenantId: string, dettagli: {
  cantiere?: NonNullable<DettagliFormulario["cantiere"]>;
  autorizzazione?: DettagliFormulario["autorizzazioni"][number];
}): Promise<void> {
  const esito = esitoVuoto();
  if (dettagli.cantiere?.indirizzo.trim()) await registraCantiere(azienda, dettagli.cantiere, tenantId, esito);
  if (dettagli.autorizzazione?.numero.trim()) await registraAutorizzazione(azienda, dettagli.autorizzazione, tenantId, esito);
  if (esito.errori.length) throw new Error(esito.errori.join(" · "));
}



/** Ricerca l'azienda già presente in anagrafica, senza crearne una nuova. */
async function trovaAzienda(soggetto: SoggettoFormulario) {
  const id = soggetto.identificativo.replace(/\s/g, "");
  if (id.length > 3) {
    const { data } = await supabase
      .from("anagrafica_aziende_mp")
      .select("id,ragione_sociale,indirizzo,citta,provincia,cap,codice_fiscale,partita_iva")
      .or(`codice_fiscale.eq.${id},partita_iva.eq.${id}`)
      .limit(5);
    if (data && data.length > 0) return data[0];
  }

  const { data } = await supabase
    .from("anagrafica_aziende_mp")
    .select("id,ragione_sociale,indirizzo,citta,provincia,cap,codice_fiscale,partita_iva")
    .ilike("ragione_sociale", soggetto.denominazione)
    .limit(5);
  const atteso = normalizzaTesto(soggetto.denominazione);
  return (data || []).find((r: any) => normalizzaTesto(r.ragione_sociale) === atteso) ?? null;
}

/** Registra la sede operativa solo se non coincide con la sede legale né con una già presente. */
async function registraSedeOperativa(
  azienda: any,
  indirizzo: string,
  esito: EsitoRegistrazione,
) {
  const parti = scomponiIndirizzo(indirizzo);
  if (!parti.via) return;

  const chiaveNuova = chiaveIndirizzo({
    indirizzo: parti.via,
    cap: parti.cap,
    comune: parti.comune,
    provincia: parti.provincia,
  });
  if (!chiaveNuova) return;

  const chiaveSedeLegale = chiaveIndirizzo(azienda);
  if (chiaveNuova === chiaveSedeLegale) return;
  // Indirizzo scritto per esteso ma coincidente con la sede legale.
  if (chiaveSedeLegale && chiaveSedeLegale.includes(chiaveNuova)) return;

  const { data: esistenti } = await supabase
    .from("cliente_unita_locali")
    .select("id,denominazione,indirizzo,comune,provincia,cap")
    .eq("cliente_id", azienda.id)
    .limit(500);
  const giaPresente = (esistenti || []).some((s: any) => chiaveIndirizzo(s) === chiaveNuova);
  if (giaPresente) return;

  const { error } = await supabase.from("cliente_unita_locali").insert({
    cliente_id: azienda.id,
    denominazione: parti.comune || parti.via,
    indirizzo: parti.via,
    comune: parti.comune || null,
    provincia: parti.provincia || null,
    cap: parti.cap || null,
  } as any);
  if (error) {
    esito.errori.push(`Sede operativa di ${azienda.ragione_sociale}: ${error.message}`);
    return;
  }
  esito.sediCreate.push(`${azienda.ragione_sociale} — ${[parti.via, parti.comune].filter(Boolean).join(", ")}`);
}

/**
 * Registra in anagrafica tutto ciò che nel formulario è stato scritto a mano
 * e ancora non c'è: aziende, sedi operative, cantiere, targhe, autista e
 * autorizzazioni. Aggiunge soltanto: non modifica né cancella schede
 * esistenti e non tocca mai registro, giacenze o dati storici.
 */
export async function registraAnagraficheFormulario(
  d: Record<string, any>,
  tenantId: string = ANAGRAFICA_TENANT_ID,
): Promise<EsitoRegistrazione> {
  const esito = esitoVuoto();
  const aziende = new Map<Ruolo, any>();
  const perChiave = new Map<string, any>();

  for (const soggetto of soggettiPerRuolo(d)) {
    const chiave = normalizzaTesto(soggetto.identificativo) || normalizzaTesto(soggetto.denominazione);
    try {
      let azienda = perChiave.get(chiave) ?? (await trovaAzienda(soggetto));

      if (!azienda) {
        const parti = scomponiIndirizzo(soggetto.indirizzo);
        const identificativo = soggetto.identificativo.replace(/\s/g, "").toUpperCase();
        const isPartitaIva = /^\d{11}$/.test(identificativo);
        const creata = await upsertSoggetto({
          tenantId,
          ragioneSociale: soggetto.denominazione,
          codiceFiscale: isPartitaIva ? "" : identificativo,
          partitaIva: isPartitaIva ? identificativo : "",
          indirizzo: parti.via,
          comune: parti.comune,
          provincia: parti.provincia,
          cap: parti.cap,
          categoria: soggetto.ruolo,
        });
        esito.aziendeCreate.push(soggetto.denominazione);
        azienda = {
          id: creata.azienda_id,
          ragione_sociale: soggetto.denominazione,
          indirizzo: parti.via,
          citta: parti.comune,
          provincia: parti.provincia,
          cap: parti.cap,
        };
      } else if (soggetto.indirizzo && !perChiave.has(chiave)) {
        await registraSedeOperativa(azienda, soggetto.indirizzo, esito);
      }

      perChiave.set(chiave, azienda);
      aziende.set(soggetto.ruolo, azienda);
    } catch (e: any) {
      esito.errori.push(`${soggetto.denominazione}: ${e?.message || e}`);
    }
  }

  const dettagli = dettagliDalFormulario(d);
  const prova = async (etichetta: string, azione: () => Promise<void>) => {
    try {
      await azione();
    } catch (e: any) {
      esito.errori.push(`${etichetta}: ${e?.message || e}`);
    }
  };

  const produttore = aziende.get("PRODUTTORE");
  if (produttore?.id && dettagli.cantiere)
    await prova("Cantiere", () => registraCantiere(produttore, dettagli.cantiere!, tenantId, esito));

  const trasportatore = aziende.get("TRASPORTATORE");
  if (trasportatore?.id)
    await prova("Targhe e autista", () => registraTargheEConducente(trasportatore, dettagli, tenantId, esito));

  for (const aut of dettagli.autorizzazioni) {
    const azienda = aziende.get(aut.ruolo);
    if (azienda?.id) await prova(`Autorizzazione ${aut.numero}`, () => registraAutorizzazione(azienda, aut, tenantId, esito));
  }

  return esito;
}

/** Messaggio leggibile dell'esito, o stringa vuota se non è cambiato nulla. */
export function descriviEsitoRegistrazione(esito: EsitoRegistrazione): string {
  const parti: string[] = [];
  if (esito.aziendeCreate.length)
    parti.push(`Nuove aziende in anagrafica: ${esito.aziendeCreate.join(", ")}`);
  if (esito.sediCreate.length)
    parti.push(`Nuove sedi operative: ${esito.sediCreate.join(" · ")}`);
  if (esito.cantieriCreati?.length)
    parti.push(`Nuovi cantieri: ${esito.cantieriCreati.join(" · ")}`);
  if (esito.targheCreate?.length)
    parti.push(`Nuove targhe: ${esito.targheCreate.join(", ")}`);
  if (esito.conducentiCreati?.length)
    parti.push(`Nuovi autisti: ${esito.conducentiCreati.join(", ")}`);
  if (esito.autorizzazioniCreate?.length)
    parti.push(`Nuove autorizzazioni: ${esito.autorizzazioniCreate.join(" · ")}`);
  return parti.join(" — ");
}

/**
 * Esegue la registrazione e mostra l'esito senza mai interrompere il
 * salvataggio o l'invio del formulario che l'ha richiesta.
 */
export async function registraAnagraficheConAvviso(
  d: Record<string, any>,
  avvisa: { success: (m: string) => void; error: (m: string) => void },
  tenantId: string = ANAGRAFICA_TENANT_ID,
): Promise<void> {
  try {
    const esito = await registraAnagraficheFormulario(d, tenantId);
    const messaggio = descriviEsitoRegistrazione(esito);
    if (messaggio) avvisa.success(messaggio);
    if (esito.errori.length) avvisa.error(`Anagrafica: ${esito.errori.join(" · ")}`);
  } catch (e: any) {
    avvisa.error(`Anagrafica non aggiornata: ${e?.message || e}`);
  }
}
