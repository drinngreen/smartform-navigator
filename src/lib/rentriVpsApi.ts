import { supabase } from "@/lib/supabaseClient";
import {
  rentriErrorCodeForStatus,
  rentriUserMessage,
  sanitizeRentriMessage,
  type RentriErrorCode,
} from "@/lib/rentriErrorMessages";
import {
  normalizzaPayloadFirRentri,
  validaPayloadFirRentri,
  messaggioValidazione,
} from "@/lib/rentriValidazione";


/** "multyproget" è il tenant esposto dal bridge, alias configurativo di "multy". */
export type RentriCliente = "multy" | "multyproget" | "niyol" | "global";

export type RentriTipoOperazione =
  | "REGISTRO"
  | "FIR_EMISSIONE"
  | "VIDIMAZIONE"
  | "LOTTO"
  | "LOTTO_PDF"
  | "LISTA_BLOCCHI"
  | "DETTAGLIO_FIR"
  | "RICERCA_FIR"
  | "LISTA_FIR_SOGGETTO"
  | "FIRMA_RICEZIONE"
  | "RICERCA_MOVIMENTI"
  | "TRANSAZIONE_REGISTRO"
  | "TRANSAZIONE_FIR"
  | "TRANSAZIONE_VIDIMAZIONE"
  | "CUSTOM";

export type RentriMethod = "GET" | "POST";

export interface RentriVpsRequest {
  cliente: RentriCliente;
  tipo_operazione: RentriTipoOperazione;
  payload: Record<string, unknown> | null;
  rentri_method?: RentriMethod;
  rentri_path?: string;
  /** true = solo verifica configurazione, nessun invio al bridge */
  dry_run?: boolean;
  /** Lettura periodica non essenziale: cede sempre il passo alle richieste manuali e agli invii. */
  background?: boolean;
  /** Lettura che deve arrivare dal RENTRI adesso, non dalla cache condivisa (prove di firma/chiusura). */
  fresco?: boolean;
}

/** Opzioni di lettura: non possono mai superare il controllo centrale, solo abbassare la priorità o evitare la cache. */
export interface RentriOpzioniLettura {
  background?: boolean;
  fresco?: boolean;
}

export interface RentriDryRunPreview {
  cliente: string;
  config_key: string;
  tipo_operazione: string;
  rentri_method: string;
  rentri_path: string;
  has_num_iscr_sito: boolean;
  has_issuer: boolean;
  has_registry_id: boolean;
  has_codice_blocco: boolean;
  blocchi_configurati: number;
  bridge_key_configurata: boolean;
  bridge_endpoint: string;
}

export interface RentriVpsResponse {
  success: boolean;
  status: number;
  data: unknown;
  /** Messaggio tecnico (già sanitizzato) — sezione "Dettagli tecnici" */
  error?: string;
  /** Messaggio leggibile da mostrare all'utente */
  userMessage?: string;
  errorCode?: RentriErrorCode;
  mode?: "dry_run" | "real";
  preview?: RentriDryRunPreview;
  validation?: Record<string, boolean>;
  errori?: string[];
  rentri_offline?: boolean;
  retry_after_ms?: number;
  /** false = la richiesta NON ha raggiunto il RENTRI (fermata dal controllo centrale o servita dalla cache). */
  sent_to_bridge?: boolean;
  /** Chi ha fermato la richiesta: sospensione, rentri_423, rentri_429, gate_locale, operazione_duplicata, operazione_da_verificare, gate_non_disponibile. */
  origine_blocco?: string;
  /** true = risposta di una lettura identica recente: non vale come prova di firma o chiusura. */
  da_cache?: boolean;
  letto_il?: string;
  /** true = ricevuta autentica di un invio identico già riuscito: nessun secondo invio. */
  duplicato?: boolean;
  /** true = esito remoto ignoto: verificare sul RENTRI prima di qualsiasi reinvio. */
  esito_incerto?: boolean;
}

const RENTRI_OFFLINE_MESSAGE = "RENTRI momentaneamente non raggiungibile: puoi continuare a compilare, modificare e salvare i FIR localmente.";

export function isRentriConnectivityError(message: string): boolean {
  return /No route to host|Connection timed out|tcp connect error|Connection refused|client error \(Connect\)|Edge function returned 500|network|aborted|timeout|offline|failed to fetch|relay/i.test(message);
}

export function isRentriOfflineResponse(response: Pick<RentriVpsResponse, "data" | "error" | "rentri_offline"> | null | undefined): boolean {
  const data = response?.data as Record<string, unknown> | null | undefined;
  const dataError = typeof data?.error === "string" ? data.error : "";
  return Boolean(response?.rentri_offline || data?.rentri_offline || isRentriConnectivityError(`${response?.error ?? ""} ${dataError}`));
}

function normalizeRentriResponse(data: unknown): RentriVpsResponse {
  if (data && typeof data === "object" && "success" in data) {
    const record = data as Record<string, unknown>;
    const nested = record.data as Record<string, unknown> | null | undefined;
    const success = Boolean(record.success);
    const status = Number(record.status ?? (record.rentri_offline ? 503 : success ? 200 : 0));
    const technical = typeof record.error === "string" ? sanitizeRentriMessage(record.error) : undefined;
    const sospensioneManuale = nested?.sospensione_manuale === true;
    const esitoIncerto = record.esito_incerto === true || nested?.esito_incerto === true || nested?.da_verificare === true;

    return {
      success,
      status,
      data: record.data ?? null,
      error: technical,
      userMessage: success
        ? "Operazione completata."
        : sospensioneManuale
          ? technical ?? "Collegamento RENTRI Multy sospeso su richiesta: nessun tentativo viene inoltrato."
          : (typeof record.origine_blocco === "string" || esitoIncerto) && technical
            ? technical
            : rentriUserMessage(status, technical),
      errorCode: (typeof record.error_code === "string"
        ? (record.error_code as RentriErrorCode)
        : rentriErrorCodeForStatus(status)),
      mode: record.mode === "dry_run" ? "dry_run" : "real",
      preview: (record.preview as RentriDryRunPreview) ?? undefined,
      validation: (record.validation as Record<string, boolean>) ?? undefined,
      errori: Array.isArray(record.errori) ? (record.errori as string[]) : undefined,
      rentri_offline: Boolean(record.rentri_offline || nested?.rentri_offline),
      retry_after_ms: typeof record.retry_after_ms === "number" ? record.retry_after_ms : undefined,
      sent_to_bridge: typeof record.sent_to_bridge === "boolean" ? record.sent_to_bridge : undefined,
      origine_blocco: typeof record.origine_blocco === "string" ? record.origine_blocco : undefined,
      da_cache: record.da_cache === true ? true : undefined,
      letto_il: typeof record.letto_il === "string" ? record.letto_il : undefined,
      duplicato: record.duplicato === true ? true : undefined,
      esito_incerto: esitoIncerto ? true : undefined,
    };
  }

  return {
    success: false,
    status: 0,
    data: data ?? null,
    error: "Risposta RENTRI non valida",
    userMessage: "Risposta del servizio non valida. Riprovare più tardi.",
    errorCode: "UNKNOWN",
  };
}

export interface RentriAccettazionePayload {
  data_ora_ricezione: string;
  quantita_ricevuta: {
    valore: number;
    unita_misura: string;
  };
  esito_conferimento: string;
  num_iscr_sito: string;
  motivazione?: string;
}

/** Legge il body strutturato dalla Response allegata agli errori non-2xx di functions.invoke */
async function readInvokeError(
  error: unknown,
): Promise<{ status: number; body: Record<string, unknown> | null; text: string | null }> {
  const context = (error as { context?: unknown } | null)?.context as Response | undefined;
  if (!context || typeof context.text !== "function") {
    return { status: 0, body: null, text: null };
  }
  const status = Number(context.status ?? 0);
  try {
    const text = await context.clone().text();
    try {
      const parsed = JSON.parse(text);
      return {
        status,
        body: parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null,
        text,
      };
    } catch {
      return { status, body: null, text };
    }
  } catch {
    return { status, body: null, text: null };
  }
}

/* ── Coda unica del browser ──
 * Il limite vero è sul server (controllo centrale nel database). Qui si evita solo di
 * moltiplicare le richieste: per ogni società parte una richiesta alla volta, gli invii
 * e le richieste manuali passano davanti alle letture periodiche, e dopo uno stop
 * (sospensione, 423, 429) le richieste in coda si fermano subito senza raggiungere il server. */
const ISSUER_CLIENTE: Record<string, string> = {
  multy: "12347770013", multyproget: "12347770013", niyol: "09879800010", global: "08934760961", globalreco: "08934760961",
};
const TIPI_INVIO = new Set(["REGISTRO", "FIR_EMISSIONE", "VIDIMAZIONE", "FIRMA_RICEZIONE"]);
interface VoceCoda { request: RentriVpsRequest; resolve: (r: RentriVpsResponse) => void }
const corsie = new Map<string, { attiva: boolean; invii: VoceCoda[]; manuali: VoceCoda[]; automatiche: VoceCoda[] }>();
const fermi = new Map<string, { finoA: number; risposta: RentriVpsResponse }>();

/** Solo per le prove: svuota code e stop locali. */
export function azzeraCodaRentri(): void { corsie.clear(); fermi.clear(); }

function durataStopLocale(res: RentriVpsResponse): number {
  if (res.success) return 0;
  const origine = res.origine_blocco ?? "";
  if (origine === "sospensione" || origine === "rentri_423" || res.status === 423) return 60_000;
  if (origine === "rentri_429") return Math.min(Math.max(res.retry_after_ms ?? 60_000, 10_000), 5 * 60_000);
  if (origine === "gate_non_disponibile") return 10_000;
  return 0;
}

async function eseguiInCoda(chiave: string, request: RentriVpsRequest): Promise<RentriVpsResponse> {
  const fermo = fermi.get(chiave);
  if (fermo && fermo.finoA > Date.now()) return { ...fermo.risposta, sent_to_bridge: false };
  const res = await chiamaProxyRentri(request);
  const stop = durataStopLocale(res);
  if (stop > 0) fermi.set(chiave, { finoA: Date.now() + stop, risposta: res });
  else if (res.success) fermi.delete(chiave);
  return res;
}

async function scorriCoda(chiave: string): Promise<void> {
  const corsia = corsie.get(chiave);
  if (!corsia || corsia.attiva) return;
  corsia.attiva = true;
  try {
    for (;;) {
      const voce = corsia.invii.shift() ?? corsia.manuali.shift() ?? corsia.automatiche.shift();
      if (!voce) break;
      voce.resolve(await eseguiInCoda(chiave, voce.request));
    }
  } finally {
    corsia.attiva = false;
  }
}

export function inviaOperazioneRentri(request: RentriVpsRequest): Promise<RentriVpsResponse> {
  // La verifica di configurazione non raggiunge mai il RENTRI: non occupa la coda.
  if (request.dry_run) return chiamaProxyRentri(request);
  const cliente = String(request.cliente ?? "").trim().toLowerCase();
  const chiave = ISSUER_CLIENTE[cliente] ?? cliente;
  let corsia = corsie.get(chiave);
  if (!corsia) { corsia = { attiva: false, invii: [], manuali: [], automatiche: [] }; corsie.set(chiave, corsia); }
  const invio = request.rentri_method ? request.rentri_method === "POST" : TIPI_INVIO.has(request.tipo_operazione);
  const lista = invio ? corsia.invii : request.background ? corsia.automatiche : corsia.manuali;
  return new Promise<RentriVpsResponse>((resolve) => {
    lista.push({ request, resolve });
    void scorriCoda(chiave);
  });
}

async function chiamaProxyRentri(
  request: RentriVpsRequest
): Promise<RentriVpsResponse> {
  try {
    const { data, error } = await supabase.functions.invoke("rentri-vps-proxy", {
      body: request,
    });

    if (error) {
      const { status, body } = await readInvokeError(error);

      // FunctionsHttpError con body JSON strutturato dalla Edge Function
      if (body && "success" in body) {
        const normalized = normalizeRentriResponse(body);
        return { ...normalized, success: false, status: normalized.status || status };
      }

      // FunctionsHttpError con body non JSON → status HTTP ancora utilizzabile
      if (status >= 400) {
        return {
          success: false,
          status,
          data: null,
          error: sanitizeRentriMessage(error.message),
          userMessage: rentriUserMessage(status),
          errorCode: rentriErrorCodeForStatus(status),
          rentri_offline: status === 502 || status === 503 || status === 504,
        };
      }

      // FunctionsRelayError / FunctionsFetchError: nessuna Response utilizzabile
      const offline = isRentriConnectivityError(error.message ?? "");
      return {
        success: false,
        status: offline ? 503 : 0,
        data: null,
        error: sanitizeRentriMessage(error.message),
        userMessage: offline ? RENTRI_OFFLINE_MESSAGE : "Operazione non riuscita: servizio non raggiungibile.",
        errorCode: offline ? "BRIDGE_UNAVAILABLE" : "NETWORK_ERROR",
        rentri_offline: offline,
      };
    }

    return normalizeRentriResponse(data);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const offline = isRentriConnectivityError(message);
    return {
      success: false,
      status: offline ? 503 : 0,
      data: null,
      error: sanitizeRentriMessage(message),
      userMessage: offline ? RENTRI_OFFLINE_MESSAGE : "Operazione non riuscita.",
      errorCode: offline ? "BRIDGE_UNAVAILABLE" : "NETWORK_ERROR",
      rentri_offline: offline,
    };
  }

}


/* ── Dry-run: verifica configurazione, nessun invio ── */

/**
 * Verifica la configurazione RENTRI senza inviare nulla al bridge.
 * La Edge Function in modalità dry_run non esegue alcuna fetch esterna.
 */
export function verificaConfigurazioneRentri(
  cliente: RentriCliente,
  tipoOperazione: RentriTipoOperazione = "LISTA_BLOCCHI",
  payload: Record<string, unknown> | null = null,
  route?: { method: RentriMethod; path: string },
) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: tipoOperazione,
    payload,
    dry_run: true,
    ...(route ? { rentri_method: route.method, rentri_path: route.path } : {}),
  });
}

/* ── Helper functions ── */


export function listaBlocchi(cliente: RentriCliente) {
  return inviaOperazioneRentri({ cliente, tipo_operazione: "LISTA_BLOCCHI", payload: {} });
}

export function richiestaVidimazione(cliente: RentriCliente, quantita: number, codiceBlocco?: string, numIscrSito?: string) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "VIDIMAZIONE",
    payload: { quantita, codice_blocco: codiceBlocco, num_iscr_sito: numIscrSito },
  });
}

export function leggiLotto(cliente: RentriCliente, codiceBlocco: string, progressivo: number | string) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "LOTTO",
    payload: { codice_blocco: codiceBlocco, progressivo },
  });
}

export function scaricaPdfLotto(cliente: RentriCliente, codiceBlocco: string, progressivo: number | string) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "LOTTO_PDF",
    payload: { codice_blocco: codiceBlocco, progressivo },
  });
}

export function emissioneFir(cliente: RentriCliente, firPayload: Record<string, unknown>) {
  // Validazione pre-invio: i dati non conformi non partono mai verso il RENTRI.
  const payload = normalizzaPayloadFirRentri(firPayload);
  const errori = validaPayloadFirRentri(payload);
  if (errori.length > 0) {
    const messaggio = messaggioValidazione(errori);
    const risposta: RentriVpsResponse = {
      success: false,
      status: 0,
      data: { model_state: Object.fromEntries(errori.map((e) => [e.campo, [e.messaggio]])) },
      error: messaggio,
      userMessage: messaggio,
      errorCode: "VALIDATION",
    };
    return Promise.resolve(risposta);
  }
  // Il RENTRI non accetta i dati del trasporto dentro l'emissione (il modello
  // DatiPartenzaModel non li prevede e li scarta): vengono inviati subito dopo
  // con POST /formulari/v1.0/{numero_fir}/trasporto (vedi inviaFirmaRentri).
  const dp = { ...((payload.dati_partenza ?? {}) as Record<string, unknown>) };
  delete dp.dati_trasporto_partenza;
  return inviaOperazioneRentri({ cliente, tipo_operazione: "FIR_EMISSIONE", payload: { ...payload, dati_partenza: dp } });
}

export function dettaglioFir(cliente: RentriCliente, uuidFir: string) {
  return inviaOperazioneRentri({ cliente, tipo_operazione: "DETTAGLIO_FIR", payload: { uuid_fir: uuidFir } });
}

export function ricercaFir(cliente: RentriCliente, numeroFir: string) {
  return inviaOperazioneRentri({ cliente, tipo_operazione: "RICERCA_FIR", payload: { numero_fir: numeroFir } });
}

/* ── Catalogo registri RENTRI e unità locali (dati ufficiali) ── */

export interface RentriRegistro {
  id: string;
  nome: string;
  tipo: "IMPIANTO" | "TRASPORTO" | "INTERMEDIARIO";
}

export const RENTRI_UNITA_LOCALI: Record<string, string> = {
  multy: "OP2501XMQ021914-TO0001",
  niyol: "OP2501SXW021767-TO0001",
  global: "OP2501RMK022692-TO0001",
};

export const RENTRI_ISSUERS: Record<string, string> = {
  multy: "12347770013",
  niyol: "09879800010",
  global: "08934760961",
};

/** Blocco di vidimazione corrente per ciascuna società. */
export const RENTRI_BLOCCO_CORRENTE: Record<string, string> = {
  multy: "ZRZXR",
  niyol: "BPJMG",
};

export const RENTRI_REGISTRI: Record<string, RentriRegistro[]> = {
  multy: [
    { id: "RAH20NP7O40", nome: "Registro Impianto / Produttore", tipo: "IMPIANTO" },
    { id: "RQCTGTP7NT0", nome: "Registro Trasporto (Conto Proprio)", tipo: "TRASPORTO" },
    { id: "RQEL39R7NS0", nome: "Registro Intermediario", tipo: "INTERMEDIARIO" },
  ],
  niyol: [{ id: "RTR31497PX0", nome: "Registro Trasporto", tipo: "TRASPORTO" }],
  global: [{ id: "R6QSWHZ6HJV", nome: "Registro Global Reco", tipo: "IMPIANTO" }],
};

/** Normalizza `multyproget` → `multy` per la lettura del catalogo. */
export function rentriConfigKey(cliente: RentriCliente): string {
  const n = String(cliente).toLowerCase();
  if (n === "multyproget") return "multy";
  if (n === "globalreco") return "global";
  return n;
}

export function registriDisponibili(cliente: RentriCliente): RentriRegistro[] {
  return RENTRI_REGISTRI[rentriConfigKey(cliente)] ?? [];
}

export function inserimentoMovimento(
  cliente: RentriCliente,
  movimenti: unknown[],
  registroId?: string,
) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "REGISTRO",
    payload: { movimenti, ...(registroId ? { registro_id: registroId } : {}) },
  });
}

export function ricercaMovimenti(
  cliente: RentriCliente,
  dataDa: string,
  dataA: string,
  registroId?: string,
) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "RICERCA_MOVIMENTI",
    payload: { data_da: dataDa, data_a: dataA, ...(registroId ? { registro_id: registroId } : {}) },
  });
}

export function statoTransazioneRegistro(
  cliente: RentriCliente,
  transazioneId: string,
  registroId?: string,
) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "TRANSAZIONE_REGISTRO",
    payload: { transazione_id: transazioneId, ...(registroId ? { registro_id: registroId } : {}) },
  });
}

export function statoTransazioneFir(cliente: RentriCliente, transazioneId: string) {
  return inviaOperazioneRentri({ cliente, tipo_operazione: "TRANSAZIONE_FIR", payload: { transazione_id: transazioneId } });
}

/** Stato di una transazione di VIDIMAZIONE (endpoint diverso da quello dei formulari) */
export function statoTransazioneVidimazione(cliente: RentriCliente, transazioneId: string) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "TRANSAZIONE_VIDIMAZIONE",
    payload: { transazione_id: transazioneId },
  });
}


export function firmaRicezione(cliente: RentriCliente, firPayload: Record<string, unknown>) {
  return inviaOperazioneRentri({ cliente, tipo_operazione: "FIRMA_RICEZIONE", payload: firPayload });
}

/** Elenco dei formulari del soggetto (fonte unica per i "FIR in arrivo da firmare"). */
export function listaFirSoggetto(
  cliente: RentriCliente,
  opts: { numIscrSito?: string; dataDa?: string; dataA?: string } = {},
) {
  return inviaOperazioneRentri({
    cliente,
    tipo_operazione: "LISTA_FIR_SOGGETTO",
    payload: {
      ...(opts.numIscrSito ? { num_iscr_sito: opts.numIscrSito } : {}),
      ...(opts.dataDa ? { data_da: opts.dataDa } : {}),
      ...(opts.dataA ? { data_a: opts.dataA } : {}),
    },
  });
}

/** Estrae il transaction id dalla risposta RENTRI, comunque annidato. */
export function estraiTransazioneId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const direct = r.transazione_id ?? r.transazioneId ?? r.identificativo_transazione ?? r.id_transazione;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  for (const nested of [r.data, r.risposta, r.result]) {
    const found = estraiTransazioneId(nested);
    if (found) return found;
  }
  return null;
}

/**
 * Progressivo successivo calcolato dal listato reale del registro RENTRI.
 * Mai dedotto da suggerimenti automatici: se il registro non è leggibile, restituisce null.
 */
export async function prossimoProgressivoRegistro(
  cliente: RentriCliente,
  registroId: string,
  dataDa: string,
  dataA: string,
): Promise<number | null> {
  const res = await ricercaMovimenti(cliente, dataDa, dataA, registroId);
  if (!res.success) return null;
  const raw = res.data as unknown;
  const rows: unknown[] = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as Record<string, unknown>)?.movimenti)
      ? ((raw as Record<string, unknown>).movimenti as unknown[])
      : [];
  let max = 0;
  for (const row of rows) {
    const r = row as Record<string, unknown>;
    const n = Number(r?.progressivo ?? r?.numero_progressivo ?? r?.numeroProgressivo ?? 0);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export interface EsitoVerificato {
  invio: RentriVpsResponse;
  transazioneId: string | null;
  /** IN_VERIFICA | CONFERMATO | DA_ANALIZZARE */
  esitoFinale: "IN_VERIFICA" | "CONFERMATO" | "DA_ANALIZZARE";
  dettaglioTransazione?: RentriVpsResponse;
}

/**
 * Invia i movimenti al registro e verifica davvero l'esito:
 * `202 Accepted` non è considerato successo finché la transazione non risulta conclusa.
 */
export async function inviaMovimentiRegistroVerificato(
  cliente: RentriCliente,
  movimenti: unknown[],
  registroId?: string,
  opts: { tentativi?: number; attesaMs?: number } = {},
): Promise<EsitoVerificato> {
  const invio = await inserimentoMovimento(cliente, movimenti, registroId);
  const transazioneId = estraiTransazioneId(invio.data);

  if (!invio.success) {
    return { invio, transazioneId, esitoFinale: "DA_ANALIZZARE" };
  }
  if (!transazioneId) {
    // Nessuna transazione da seguire: l'esito è quello dell'API.
    return { invio, transazioneId: null, esitoFinale: invio.status === 202 ? "IN_VERIFICA" : "CONFERMATO" };
  }

  // Per i registri il RENTRI NON espone l'endpoint /transazioni|/transazione:
  // interrogarlo produce sempre 404 (rumore di errore in console e nei log).
  // L'esito viene verificato a monte rileggendo il registro.
  void opts;


  return { invio, transazioneId, esitoFinale: "IN_VERIFICA" };
}

/**
 * Il gateway RENTRI (IIS) restituisce a volte un 502/503/504 istantaneo e transitorio.
 * Si ripete UNA sola volta e solo una lettura (GET) che ha davvero raggiunto il RENTRI:
 * mai una POST (l'esito remoto sarebbe ignoto), mai una richiesta fermata dal controllo
 * centrale, mai dopo un 423/429. La ripetizione passa anch'essa dal controllo centrale.
 */
const RENTRI_TRANSIENT_STATUS = new Set([502, 503, 504]);

export async function inviaOperazioneRentriCustom(
  cliente: RentriCliente,
  method: RentriMethod,
  path: string,
  payload: Record<string, unknown> | null = null,
  opzioni: RentriOpzioniLettura = {},
) {
  const send = () =>
    inviaOperazioneRentri({
      cliente,
      tipo_operazione: "CUSTOM",
      rentri_method: method,
      rentri_path: path,
      payload,
      ...(method === "GET" && opzioni.background ? { background: true } : {}),
      ...(method === "GET" && opzioni.fresco ? { fresco: true } : {}),
    });

  const res = await send();
  if (method !== "GET" || opzioni.background) return res;
  if (res.success || res.sent_to_bridge === false || res.origine_blocco || !RENTRI_TRANSIENT_STATUS.has(Number(res.status))) return res;
  await new Promise((r) => setTimeout(r, 1500));
  return send();
}

/** Codice fiscale ufficiale usato come `identificativo_soggetto` nelle API Formulari RENTRI */
export const RENTRI_CF_SOGGETTO: Record<string, string> = {
  multy: "12347770013",
  niyol: "09879800010",
  global: "08934760961",
};

function soggettoQuery(cliente: RentriCliente, codiceFiscale?: string, numIscrSito?: string) {
  const key = rentriConfigKey(cliente);
  return new URLSearchParams({
    identificativo_soggetto: codiceFiscale || RENTRI_CF_SOGGETTO[key] || "",
    num_iscr_sito: numIscrSito || RENTRI_UNITA_LOCALI[key] || "",
  });
}

/** Elenco formulari RENTRI visibili al soggetto (produttore/destinatario/trasportatore) */
export function elencoFormulariRentri(
  cliente: RentriCliente,
  codiceFiscale?: string,
  numIscrSito?: string,
  opzioni: RentriOpzioniLettura = {},
) {
  return inviaOperazioneRentriCustom(
    cliente,
    "GET",
    `/formulari/v1.0?${soggettoQuery(cliente, codiceFiscale, numIscrSito).toString()}&${finestraRecente()}`,
    null,
    opzioni,
  );
}

/** Finestra emissione ultimi 30 giorni: senza date il RENTRI risponde lento/instabile (500 dal bridge). */
function finestraRecente(giorni = 30) {
  const a = new Date();
  const da = new Date(a.getTime() - giorni * 86400000);
  return `data_emissione_da=${da.toISOString().slice(0, 10)}&data_emissione_a=${a.toISOString().slice(0, 10)}`;
}

/** Dettaglio completo di un formulario RENTRI (numero senza spazi) */
export function dettaglioFormularioRentri(
  cliente: RentriCliente,
  numeroFir: string,
  codiceFiscale?: string,
  numIscrSito?: string,
  opzioni: RentriOpzioniLettura = {},
) {
  const id = numeroFir.replace(/\s+/g, "");
  return inviaOperazioneRentriCustom(
    cliente,
    "GET",
    `/formulari/v1.0/${id}?${soggettoQuery(cliente, codiceFiscale, numIscrSito).toString()}`,
    null,
    opzioni,
  );
}

export function listaFirInArrivoDestinatario(
  cliente: RentriCliente,
  codiceFiscale?: string,
  numIscrSito?: string,
  opzioni: RentriOpzioniLettura = {},
) {
  return elencoFormulariRentri(cliente, codiceFiscale, numIscrSito, opzioni);
}

export function accettaFirInArrivoDestinatario(
  cliente: RentriCliente,
  idFir: string,
  payload: RentriAccettazionePayload,
  codiceFiscale?: string,
) {
  const id = idFir.replace(/\s+/g, "");
  return inviaOperazioneRentriCustom(
    cliente,
    "POST",
    `/formulari/v1.0/${id}/accettazione?${soggettoQuery(cliente, codiceFiscale, payload.num_iscr_sito).toString()}`,
    payload as unknown as Record<string, unknown>,
  );
}

/* ── Async Vidimazione orchestrator ── */

export interface VidimazioneAsyncResult {
  numeri: string[];
  transazione_id?: string;
  pending: boolean;
  partial: boolean;
}

const FIR_NUMBER_REGEX = /^[A-Z]{5}\s+\d{6}\s+[A-Z]{2}$/;

function formatProgressivo(value: number | string): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  return /^\d+$/.test(raw) ? raw.padStart(6, "0") : raw;
}

function normalizeFirNumber(value: unknown): string {
  const normalized = String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
  return FIR_NUMBER_REGEX.test(normalized) ? normalized : "";
}

function readBlockProgressivo(blocchiRes: RentriVpsResponse, codiceBlocco: string): number {
  const payload = blocchiRes.data as any;
  const blocchi = Array.isArray(payload?.blocchi)
    ? payload.blocchi
    : Array.isArray(payload)
      ? payload
      : [];

  const blocco = blocchi.find((b: any) => b?.codice_blocco === codiceBlocco);
  const progressivo = Number(blocco?.numero_fir_vidimati ?? blocco?.progressivo ?? 0);
  return Number.isFinite(progressivo) ? progressivo : 0;
}

function collectFirNumbers(value: unknown, found = new Set<string>()): Set<string> {
  if (value == null) return found;

  if (typeof value === "string") {
    const normalized = normalizeFirNumber(value);
    if (normalized) found.add(normalized);
    return found;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectFirNumbers(item, found);
    return found;
  }

  if (typeof value === "object") {
    const record = value as Record<string, unknown>;

    for (const key of ["numero_fir", "numeroFir", "firNumber", "numero"]) {
      const normalized = normalizeFirNumber(record[key]);
      if (normalized) found.add(normalized);
    }

    for (const nested of Object.values(record)) {
      collectFirNumbers(nested, found);
    }
  }

  return found;
}

/**
 * Orchestrates the full async vidimazione flow:
 * 1. Read LISTA_BLOCCHI to get current count
 * 2. Send VIDIMAZIONE request
 * 3. If numbers returned immediately → use them
 * 4. Otherwise poll transaction + LOTTO until RENTRI really exposes all requested numbers
 */
export async function vidimaFIRAsync(
  cliente: RentriCliente,
  quantita: number,
  codiceBlocco: string,
  numIscrSito?: string,
  onProgress?: (msg: string) => void,
): Promise<VidimazioneAsyncResult> {
  onProgress?.("Lettura stato blocco…");
  const blocchiRes = await listaBlocchi(cliente);
  const startProgressivo = readBlockProgressivo(blocchiRes, codiceBlocco);

  onProgress?.("Invio richiesta vidimazione…");
  const vidRes = await richiestaVidimazione(cliente, quantita, codiceBlocco, numIscrSito);
  const vidData = (vidRes.data as any) || {};
  const transazioneId = vidData.transazione_id || vidData.transazioneId || vidData.id_transazione || undefined;

  const numeri = extractFirNumbers(vidData);
  const knownNumbers = new Set(numeri);
  const retrievedProgressivi = new Set<number>();
  let maxProgressivoToRead = startProgressivo;

  if (numeri.length >= quantita) {
    return {
      numeri: numeri.slice(0, quantita),
      transazione_id: transazioneId,
      pending: false,
      partial: false,
    };
  }

  if (!transazioneId && !vidRes.success && numeri.length === 0) {
    return { numeri: [], transazione_id: undefined, pending: false, partial: false };
  }

  onProgress?.("Richiesta accettata, recupero numeri in corso…");
  const maxRetries = 3;

  for (let attempt = 0; attempt < maxRetries && numeri.length < quantita; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
    }

    try {
      const blocchiPollRes = await listaBlocchi(cliente);
      const currentProgressivo = readBlockProgressivo(blocchiPollRes, codiceBlocco);
      maxProgressivoToRead = Math.max(maxProgressivoToRead, currentProgressivo);
    } catch {
      // keep last known progressivo window
    }

    // Il RENTRI non espone endpoint di stato transazione per la vidimazione
    // (/transazioni|/transazione rispondono sempre 404): i numeri vidimati si
    // leggono esclusivamente da LISTA_BLOCCHI + LOTTO qui sotto.

    const releasedCount = Math.max(0, maxProgressivoToRead - startProgressivo);
    const cappedMaxProgressivo = Math.min(startProgressivo + quantita, maxProgressivoToRead);

    onProgress?.(
      `Recupero numeri… ${numeri.length}/${quantita} (rilasciati ${Math.min(releasedCount, quantita)}/${quantita}, tentativo ${attempt + 1}/${maxRetries})`,
    );

    for (let p = startProgressivo + 1; p <= cappedMaxProgressivo && numeri.length < quantita; p++) {
      if (retrievedProgressivi.has(p)) continue;

      try {
        const lottoRes = await leggiLotto(cliente, codiceBlocco, formatProgressivo(p));
        if (!lottoRes.success) continue;

        const lottoNumbers = extractFirNumbers(lottoRes.data);
        if (lottoNumbers.length === 0) continue;

        retrievedProgressivi.add(p);

        for (const firNum of lottoNumbers) {
          if (!knownNumbers.has(firNum)) {
            knownNumbers.add(firNum);
            numeri.push(firNum);
          }
        }
      } catch {
        // specific progressivo not ready yet, retry on next cycle
      }
    }
  }

  return {
    numeri: numeri.slice(0, quantita),
    transazione_id: transazioneId,
    pending: numeri.length === 0,
    partial: numeri.length > 0 && numeri.length < quantita,
  };
}

/** Extract FIR numbers from any response shape */
function extractFirNumbers(data: unknown): string[] {
  return Array.from(collectFirNumbers(data));
}
