/**
 * Firma di partenza xFIR — canale remoto ca-rentri (CON CONFERMA MOBILE).
 *
 * REGOLE NON NEGOZIABILI:
 *  - MAI firmare il digest localmente con il certificato di interoperabilità
 *    (multyproget.p12): quel certificato serve solo a autenticare le API.
 *  - MAI chiamare /hash se il FIR non è in FirmaProduttoreTrasportatoreIniziale.
 *  - MAI chiamare /signatures/sign-hash prima della conferma sul dispositivo
 *    mobile (RENTRI risponde sign.sadAutorizzazioneNonConfermata).
 *  - MAI riusare token, digest_to_sign o sad di una sessione precedente.
 *  - Nessun polling automatico, retry o salvataggio dei segreti di firma.
 */
import { supabase } from "@/lib/supabaseClient";
import {
  inviaOperazioneRentriCustom,
  rentriConfigKey,
  RENTRI_CF_SOGGETTO,
  RENTRI_UNITA_LOCALI,
  type RentriCliente,
  type RentriVpsResponse,
} from "@/lib/rentriVpsApi";

export const HASH_ALGO_SHA256 = "2.16.840.1.101.3.4.2.1";
export const SIGN_ALGO_ECDSA_SHA256 = "1.2.840.10045.4.3.2";

export const STATO_TRASPORTO_INIZIALE = "InserimentoTrasportoIniziale";
export const STATO_FIRMABILE = "FirmaProduttoreTrasportatoreIniziale";
export const STATO_PARTITO = "InserimentoAccettazione";

export interface XfirCredential {
  credentials_id: string;
  description?: string;
  auth_mode?: string;
  auth_expression?: string;
  raw: Record<string, unknown>;
}

export interface XfirCredentialInfo {
  credentials_id: string;
  certificato: string;
  sign_algo: string;
  auth_mode: string;
  auth_expression: string;
  description: string;
  raw: Record<string, unknown>;
}

export interface XfirStepLog {
  step: string;
  method: string;
  path: string;
  request: unknown;
  response: unknown;
  status: number;
  at: string;
}

export interface XfirSessione {
  numero_fir: string;
  credentials_id?: string;
  device_description?: string;
  digest_to_sign?: string;
  token?: string;
  handle?: string;
  authorize_at?: string;
  conferma_mobile_at?: string;
  esito_sign_hash?: string;
  esito_acquisizione_firma?: string;
  stato_finale?: string;
  log: XfirStepLog[];
}

function soggetto(cliente: RentriCliente, cf?: string, ul?: string) {
  const key = rentriConfigKey(cliente);
  return {
    cf: cf || RENTRI_CF_SOGGETTO[key] || "",
    ul: ul || RENTRI_UNITA_LOCALI[key] || "",
  };
}

function firId(numeroFir: string) {
  return encodeURIComponent(numeroFir.replace(/\s+/g, ""));
}

function logStep(
  sessione: XfirSessione,
  step: string,
  method: string,
  path: string,
  request: unknown,
  res: RentriVpsResponse,
): XfirStepLog {
  const entry: XfirStepLog = {
    step,
    method,
    path: path.replace(/(authorize-check\/)[^/?]+/i, "$1[redacted]"),
    request: request == null ? null : "[redacted]",
    response: { success: res.success, status: res.status, sent_to_bridge: res.sent_to_bridge, origine_blocco: res.origine_blocco },
    status: res.status,
    at: new Date().toISOString(),
  };
  sessione.log.push(entry);
  return entry;
}

function asRecord(value: unknown): Record<string, any> {
  return (value && typeof value === "object" ? value : {}) as Record<string, any>;
}

/** Cached, duplicated and gate-stopped results are never evidence of a signature. */
export function ricevutaFresca(res: RentriVpsResponse): boolean {
  return res.success && res.status >= 200 && res.status < 300 &&
    res.sent_to_bridge === true && !res.da_cache && !res.duplicato &&
    !res.origine_blocco && !res.esito_incerto && !res.gate_esito_non_registrato;
}

export class XfirError extends Error {
  constructor(message: string, readonly codice?: string, readonly dettaglio?: unknown) {
    super(message);
    this.name = "XfirError";
  }
}

/* ────────────── 1. Stato FIR ────────────── */

export async function getDettaglioFir(
  cliente: RentriCliente,
  numeroFir: string,
  cf?: string,
  ul?: string,
) {
  const s = soggetto(cliente, cf, ul);
  const path = `/formulari/v1.0/${firId(numeroFir)}?identificativo_soggetto=${s.cf}&num_iscr_sito=${s.ul}`;
  return { path, res: await inviaOperazioneRentriCustom(cliente, "GET", path, null, { fresco: true }) };
}

export function statoDalDettaglio(data: unknown): string {
  const d = asRecord(data);
  return String(d.stato ?? d.stato_formulario ?? d.statoFormulario ?? "").trim();
}

/** POST /trasporto — imposta/aggiorna i dati di trasporto e porta il FIR allo stato firmabile. */
export async function startTrasportoFir(
  cliente: RentriCliente,
  numeroFir: string,
  datiTrasporto: Record<string, unknown>,
  cf?: string,
  ul?: string,
) {
  const s = soggetto(cliente, cf, ul);
  const path = `/formulari/v1.0/${firId(numeroFir)}/trasporto?identificativo_soggetto=${s.cf}&num_iscr_sito=${s.ul}`;
  return { path, res: await inviaOperazioneRentriCustom(cliente, "POST", path, datiTrasporto) };
}

/* ────────────── 2. Credenziali remote ca-rentri ────────────── */

export async function listActiveCredentials(
  cliente: RentriCliente,
  cf?: string,
  ul?: string,
): Promise<{ path: string; res: RentriVpsResponse; credenziali: XfirCredential[] }> {
  const s = soggetto(cliente, cf, ul);
  const path =
    `/ca-rentri/v1.0/credentials/list?identificativo_soggetto=${s.cf}` +
    `&num_iscr_sito=${s.ul}&only_valid=true&credential_info=true&auth_info=true&certificates=None`;
  const res = await inviaOperazioneRentriCustom(cliente, "GET", path, null, { fresco: true });
  const d = asRecord(res.data);
  // Official CSC list schema: credentials_ids and optional credentials_infos.
  // Never pick a device from a list explicitly marked as not limited to valid credentials.
  const infoLista = Array.isArray(d.credentials_infos) ? d.credentials_infos : [];
  const ids = Array.isArray(d.credentials_ids) ? new Set(d.credentials_ids.map(String)) : null;
  const lista: unknown[] = d.only_valid === false ? [] : ids
    ? [...ids].map((id) => infoLista.find((item: unknown) => asRecord(item).credentials_id === id) ?? id)
    : infoLista.length > 0 ? infoLista
    : Array.isArray(d.credentials) ? d.credentials : Array.isArray(res.data) ? res.data : [];

  const credenziali = lista.map((item) => {
    if (typeof item === "string") return { credentials_id: item, raw: { credentials_id: item } };
    const r = asRecord(item);
    return {
      credentials_id: String(r.credentials_id ?? r.credentialsId ?? r.id ?? ""),
      description: r.description ? String(r.description) : undefined,
      auth_mode: r.auth?.mode ? String(r.auth.mode) : undefined,
      auth_expression: r.auth?.expression ? String(r.auth.expression) : undefined,
      raw: r,
    };
  }).filter((c) => c.credentials_id.length === 9);

  return { path, res, credenziali };
}

export async function getCredentialInfo(
  cliente: RentriCliente,
  credentialsId: string,
): Promise<{ path: string; res: RentriVpsResponse; info: XfirCredentialInfo | null }> {
  const path =
    `/ca-rentri/v1.0/credentials/info?credentials_id=${encodeURIComponent(credentialsId)}` +
    `&auth_info=true&cert_info=true&certificates=single`;
  const res = await inviaOperazioneRentriCustom(cliente, "GET", path, null, { fresco: true });
  const d = asRecord(res.data);
  const certificati: unknown[] = Array.isArray(d.cert?.certificates) ? d.cert.certificates : [];
  const certificato = certificati.length > 0 ? String(certificati[0]) : "";
  const algos: unknown[] = Array.isArray(d.key?.algo) ? d.key.algo : [];

  // CA credentials/info identifies revoked, expired and disabled certificates.
  const dal = Date.parse(String(d.cert?.valid_from ?? ""));
  const al = Date.parse(String(d.cert?.valid_to ?? ""));
  const valido = certificato && d.cert?.status === "Valid" && d.key?.status === "Enabled" &&
    Number.isFinite(dal) && Number.isFinite(al) && dal <= Date.now() && Date.now() < al &&
    algos.includes(SIGN_ALGO_ECDSA_SHA256);
  const info: XfirCredentialInfo | null = valido
    ? {
        credentials_id: credentialsId,
        certificato,
        sign_algo: SIGN_ALGO_ECDSA_SHA256,
        auth_mode: String(d.auth?.mode ?? ""),
        auth_expression: String(d.auth?.expression ?? ""),
        description: String(d.description ?? d.cert?.subject_dn ?? credentialsId),
        raw: d,
      }
    : null;

  return { path, res, info };
}

/* ────────────── 3. Hash del FIR ────────────── */

export async function getHashToSign(
  cliente: RentriCliente,
  numeroFir: string,
  certificato: string,
  cf?: string,
  ul?: string,
) {
  const s = soggetto(cliente, cf, ul);
  const path = `/formulari/v1.0/${firId(numeroFir)}/hash?identificativo_soggetto=${s.cf}&num_iscr_sito=${s.ul}`;
  const body = { certificato };
  const res = await inviaOperazioneRentriCustom(cliente, "POST", path, body);
  const d = asRecord(res.data);
  const r = asRecord(d.result ?? d);
  return {
    path,
    body,
    res,
    digest_to_sign: r.digest_to_sign ? String(r.digest_to_sign) : "",
    token: r.token ? String(r.token) : "",
    hash_algorithm: r.hash_algorithm ? String(r.hash_algorithm) : HASH_ALGO_SHA256,
  };
}

/* ────────────── 4. Autorizzazione remota (conferma mobile) ────────────── */

export async function authorizeRemoteSignature(
  cliente: RentriCliente,
  credentialsId: string,
  digestToSign: string,
  numeroFir: string,
) {
  const path = `/ca-rentri/v1.0/credentials/authorize`;
  const body = {
    credentials_id: credentialsId,
    num_signatures: 1,
    hashes: [digestToSign],
    hash_algo: HASH_ALGO_SHA256,
    description: `Firma xFIR ${numeroFir}`,
    auth_data: [{ id: "mobile" }],
  };
  const res = await inviaOperazioneRentriCustom(cliente, "POST", path, body);
  const d = asRecord(res.data);
  return {
    path,
    body,
    res,
    handle: d.handle ? String(d.handle) : "",
    sad: d.sad ? String(d.sad) : "",
    expires_in: Number(d.expires_in ?? 0),
  };
}

export async function pollAuthorizeCheck(cliente: RentriCliente, handle: string) {
  const path = `/ca-rentri/v1.0/credentials/authorize-check/${encodeURIComponent(handle)}`;
  const res = await inviaOperazioneRentriCustom(cliente, "GET", path, null, { fresco: true });
  const d = asRecord(res.data);
  const stato = String(d.status ?? d.stato ?? d.state ?? "").toLowerCase();
  // Official CA v1.0 API: HTTP 200 = authorization granted, 202 = pending.
  // Its 200 body has SAD, handle, expires_in, not a mandatory status field.
  // Reject conflicting legacy fields, a wrong handle and missing SAD.
  const positivi = new Set(["confirmed", "authorized", "confermato", "autorizzato"]);
  const rifiutato = /denied|refus|rifiut|reject|expired|scadut|cancel|annull|not.authoriz|unconfirm/.test(stato);
  const sad = typeof d.sad === "string" ? d.sad.trim() : "";
  const handleValido = d.handle == null || d.handle === handle;
  const ttlValido = d.expires_in == null || (Number.isFinite(Number(d.expires_in)) && Number(d.expires_in) > 0);
  const confermato = ricevutaFresca(res) && res.status === 200 && !!sad &&
    handleValido && ttlValido && !rifiutato && d.confirmed !== false && d.authorized !== false &&
    (!stato || positivi.has(stato));
  return { path, res, confermato, rifiutato, stato, sad };
}

/* ────────────── 5. Firma remota dell'hash ────────────── */

export async function signHashRemote(
  cliente: RentriCliente,
  credentialsId: string,
  sad: string,
  digestToSign: string,
  signAlgo: string,
) {
  const path = `/ca-rentri/v1.0/signatures/sign-hash`;
  const body = {
    credentials_id: credentialsId,
    sad,
    hashes: [digestToSign],
    sign_algo: signAlgo,
    // ECDSAWithSHA256 already specifies the hashing algorithm (official CA schema).
  };
  const res = await inviaOperazioneRentriCustom(cliente, "POST", path, body);
  const d = asRecord(res.data);
  const firme: unknown[] = Array.isArray(d.signatures)
    ? d.signatures
    : Array.isArray(d.firme)
      ? d.firme
      : Array.isArray(res.data)
        ? (res.data as unknown[])
        : [];
  const firma = firme.length > 0 ? String(firme[0]) : d.signature ? String(d.signature) : "";
  return { path, body: { ...body, sad: "***" }, res, firma };
}

/* ────────────── 6. Acquisizione firma sul FIR ────────────── */

export async function acquisizioneFirma(
  cliente: RentriCliente,
  numeroFir: string,
  certificato: string,
  token: string,
  firma: string,
  credentialsId: string,
  cf?: string,
  ul?: string,
) {
  const s = soggetto(cliente, cf, ul);
  const path =
    `/formulari/v1.0/${firId(numeroFir)}/acquisizione-firma` +
    `?identificativo_soggetto=${s.cf}&num_iscr_sito=${s.ul}`;
  const body = {
    certificato,
    token,
    firma,
    identificativo_utente: credentialsId,
  };
  const res = await inviaOperazioneRentriCustom(cliente, "POST", path, body);
  const d = asRecord(res.data);
  const transazione = d.transazione_id ?? d.transazioneId ?? d.id_transazione ?? d.id;
  return { path, body: { ...body, firma: "***" }, res, transazione_id: transazione ? String(transazione) : "" };
}

export async function pollTransazioneFormulario(cliente: RentriCliente, transazioneId: string) {
  const path = `/formulari/v1.0/transazioni/${encodeURIComponent(transazioneId)}/result`;
  const res = await inviaOperazioneRentriCustom(cliente, "GET", path, null, { fresco: true });
  const d = asRecord(res.data);
  return {
    path,
    res,
    errore: d.errore === true,
    completato: ricevutaFresca(res) && res.status === 200 && d.errore !== true,
    messaggio: String(d.messaggio ?? d.message ?? d.descrizione ?? ""),
  };
}

/* ────────────── Persistenza minima ────────────── */

export async function salvaSessioneFirma(cliente: RentriCliente, sessione: XfirSessione) {
  try {
    await supabase.from("rentri_firma_sessioni").insert([
      {
        cliente: rentriConfigKey(cliente),
        numero_fir: sessione.numero_fir,
        credentials_id: sessione.credentials_id ?? null,
        device_description: sessione.device_description ?? null,
        // Digest, token, handle and SAD are ephemeral and never persisted.
        digest_to_sign: null,
        token: null,
        handle: null,
        authorize_at: sessione.authorize_at ?? null,
        conferma_mobile_at: sessione.conferma_mobile_at ?? null,
        esito_sign_hash: sessione.esito_sign_hash ?? null,
        esito_acquisizione_firma: sessione.esito_acquisizione_firma ?? null,
        stato_finale: sessione.stato_finale ?? null,
        log_raw: sessione.log as unknown,
      } as never,
    ]);
  } catch {
    /* la persistenza non deve mai bloccare il flusso di firma */
  }
  // SAD, digest, token e handle vivono solo in memoria.
}

/* ────────────── Orchestratore ────────────── */

export type XfirFase =
  | "dettaglio"
  | "trasporto"
  | "verifica-stato"
  | "credenziali"
  | "credenziale-info"
  | "hash"
  | "authorize"
  | "scelta-credenziale"
  | "attesa-conferma"
  | "sign-hash"
  | "acquisizione-firma"
  | "transazione"
  | "verifica-finale"
  | "completato"
  | "errore";

export interface XfirProgress {
  fase: XfirFase;
  messaggio: string;
  sessione: XfirSessione;
  /** secondi rimanenti per la conferma mobile */
  scadenzaSecondi?: number;
  device?: string;
}

export interface StartDepartureOptions {
  cliente: RentriCliente;
  numeroFir: string;
  /** payload dei dati di trasporto: inviato solo se il FIR è in InserimentoTrasportoIniziale */
  datiTrasporto?: Record<string, unknown>;
  credentialsId?: string;
  codiceFiscale?: string;
  numIscrSito?: string;
  /** timeout della conferma mobile (default 180s) */
  timeoutConfermaMs?: number;
  onProgress?: (p: XfirProgress) => void;
  /** Richiede all'operatore una sola verifica esplicita, dopo la conferma sul cellulare. */
  attendiConfermaMobile?: (scadenza: number) => Promise<boolean>;
  /** Non scegliere automaticamente un altro dispositivo se ci sono più credenziali. */
  scegliCredenziale?: (credenziali: XfirCredential[]) => Promise<string | null>;
  /** interrompe l'attesa della conferma mobile */
  isAborted?: () => boolean;
}

export interface XfirResult {
  ok: boolean;
  statoFinale: string;
  sessione: XfirSessione;
  errore?: string;
  codiceErrore?: string;
}

/**
 * Flusso completo di partenza xFIR, senza scorciatoie:
 * dettaglio → (trasporto) → stato firmabile → credentials/list → credentials/info
 * → /hash → authorize → conferma mobile → sign-hash → acquisizione-firma
 * → una verifica esito → rilettura fresca stato = InserimentoAccettazione.
 * Nessun polling automatico: l'operatore conferma sul cellulare e richiede un controllo.
 */
const firmeInCorso = new Set<string>();

export async function startDepartureXfirFlow(opts: StartDepartureOptions): Promise<XfirResult> {
  const chiave = [rentriConfigKey(opts.cliente), firId(opts.numeroFir)].join(":");
  if (firmeInCorso.has(chiave)) {
    return { ok: false, statoFinale: "IN_VERIFICA", sessione: { numero_fir: opts.numeroFir, log: [] },
      errore: "Una sessione di firma per questo FIR è già in corso. Non avviarne un'altra." };
  }
  firmeInCorso.add(chiave);
  try {
    return await eseguiPartenza(opts);
  } finally {
    firmeInCorso.delete(chiave);
  }
}

async function eseguiPartenza(opts: StartDepartureOptions): Promise<XfirResult> {
  const {
    cliente,
    numeroFir,
    datiTrasporto,
    credentialsId,
    codiceFiscale,
    numIscrSito,
    timeoutConfermaMs = 180_000,
    onProgress,
    attendiConfermaMobile,
    scegliCredenziale,
    isAborted,
  } = opts;

  const sessione: XfirSessione = { numero_fir: numeroFir, log: [] };
  const emit = (fase: XfirFase, messaggio: string, extra?: Partial<XfirProgress>) =>
    onProgress?.({ fase, messaggio, sessione, ...extra });

  const fallisci = async (messaggio: string, codice?: string): Promise<XfirResult> => {
    sessione.stato_finale = sessione.stato_finale ?? "ERRORE";
    emit("errore", messaggio);
    await salvaSessioneFirma(cliente, sessione);
    return { ok: false, statoFinale: sessione.stato_finale, sessione, errore: messaggio, codiceErrore: codice };
  };

  const verifica = (res: RentriVpsResponse, messaggio: string) => {
    if (!ricevutaFresca(res)) {
      throw new XfirError(`${messaggio} (HTTP ${res.status}) — nessun reinvio automatico; verificare lo stato ufficiale.`);
    }
    if (isAborted?.()) throw new XfirError("Sessione interrotta. Verificare lo stato ufficiale prima di qualsiasi nuovo invio.");
  };
  if (!numeroFir.trim() || !attendiConfermaMobile || isAborted?.()) {
    return fallisci("Serve una conferma mobile esplicita. Nessuna richiesta inviata.");
  }

  try {
    // 1. Dettaglio FIR
    emit("dettaglio", "Lettura stato FIR dal RENTRI…");
    let det = await getDettaglioFir(cliente, numeroFir, codiceFiscale, numIscrSito);
    logStep(sessione, "dettaglio", "GET", det.path, null, det.res);
    verifica(det.res, "FIR non leggibile dal RENTRI");
    let stato = statoDalDettaglio(det.res.data);
    if (stato === STATO_PARTITO) {
      sessione.stato_finale = stato;
      emit("completato", "FIR già partito sul RENTRI: nessun nuovo invio.");
      await salvaSessioneFirma(cliente, sessione);
      return { ok: true, statoFinale: stato, sessione };
    }

    // 2. Dati di trasporto (solo se richiesto e se lo stato lo consente)
    if (stato === STATO_TRASPORTO_INIZIALE && datiTrasporto) {
      emit("trasporto", "Invio dati di trasporto…");
      const tr = await startTrasportoFir(cliente, numeroFir, datiTrasporto, codiceFiscale, numIscrSito);
      logStep(sessione, "trasporto", "POST", tr.path, datiTrasporto, tr.res);
      verifica(tr.res, "Invio dati di trasporto non confermato");

      emit("verifica-stato", "Rilettura stato FIR…");
      det = await getDettaglioFir(cliente, numeroFir, codiceFiscale, numIscrSito);
      logStep(sessione, "dettaglio-post-trasporto", "GET", det.path, null, det.res);
      verifica(det.res, "Stato post-trasporto non verificato");
      stato = statoDalDettaglio(det.res.data);
    }

    // 3. Stato firmabile obbligatorio
    if (stato !== STATO_FIRMABILE) {
      return fallisci(
        `Il FIR è in stato "${stato || "sconosciuto"}": la firma non è possibile finché non risulta ${STATO_FIRMABILE}.`,
        "fir.statoFormularioNonCompatibile",
      );
    }

    // 4. Credenziali remote attive
    emit("credenziali", "Ricerca credenziali di firma remota…");
    const lista = await listActiveCredentials(cliente, codiceFiscale, numIscrSito);
    logStep(sessione, "credentials-list", "GET", lista.path, null, lista.res);
    verifica(lista.res, "Elenco credenziali non verificato");
    if (lista.credenziali.length === 0) {
      return fallisci(
        "Nessuna credenziale di firma remota attiva per questa unità locale: serve l'onboarding del dispositivo sul portale RENTRI.",
        "credentials.nessunaAttiva",
      );
    }
    let idScelto = credentialsId;
    if (!idScelto && lista.credenziali.length === 1) idScelto = lista.credenziali[0].credentials_id;
    if (!idScelto && scegliCredenziale) {
      emit("scelta-credenziale", "Seleziona il dispositivo autorizzato per questa firma.");
      idScelto = (await scegliCredenziale(lista.credenziali)) ?? undefined;
    }
    const scelta = lista.credenziali.find((c) => c.credentials_id === idScelto);
    if (!scelta || isAborted?.()) return fallisci("Credenziale non selezionata o non più valida; firma non avviata.");
    sessione.credentials_id = scelta.credentials_id;

    // 5. Info credenziale (certificato remoto + algoritmo)
    emit("credenziale-info", "Lettura certificato remoto…");
    const info = await getCredentialInfo(cliente, scelta.credentials_id);
    logStep(sessione, "credentials-info", "GET", info.path, null, info.res);
    verifica(info.res, "Informazioni credenziale non verificate");
    if (!info.info?.sign_algo) {
      return fallisci("Certificato remoto non valido, scaduto, revocato, chiave disabilitata o algoritmo non supportato. Firma bloccata.", "credentials.certificatoNonValido");
    }
    sessione.device_description = info.info.description;

    // 6. Hash da firmare
    emit("hash", "Richiesta hash del formulario…");
    const hash = await getHashToSign(cliente, numeroFir, info.info.certificato, codiceFiscale, numIscrSito);
    logStep(sessione, "hash", "POST", hash.path, hash.body, hash.res);
    verifica(hash.res, "Richiesta hash non confermata");
    if (!hash.digest_to_sign || !hash.token || hash.hash_algorithm !== HASH_ALGO_SHA256) {
      return fallisci("Il RENTRI non ha restituito digest e token validi");
    }


    // 7. Autorizzazione con conferma mobile
    emit("authorize", "Invio notifica al dispositivo…");
    const auth = await authorizeRemoteSignature(cliente, scelta.credentials_id, hash.digest_to_sign, numeroFir);
    logStep(sessione, "authorize", "POST", auth.path, auth.body, auth.res);
    verifica(auth.res, "Autorizzazione non confermata");
    if (!auth.handle) {
      return fallisci("Autorizzazione di firma non avviata");
    }
    sessione.authorize_at = new Date().toISOString();

    // 8. Attendi l'operatore e verifica UNA volta, mai in un timer di rete.
    const ttl = Number.isFinite(auth.expires_in) && auth.expires_in > 0
      ? auth.expires_in * 1000 : 180_000;
    const scadenza = Date.now() + Math.min(timeoutConfermaMs, ttl);
    emit("attesa-conferma", "Conferma sul dispositivo e poi premi Verifica conferma.", {
      scadenzaSecondi: Math.max(0, Math.floor((scadenza - Date.now()) / 1000)),
      device: info.info.description,
    });
    const pronto = await attendiConfermaMobile(scadenza);
    if (!pronto || isAborted?.() || Date.now() >= scadenza) {
      return fallisci("Conferma annullata o scaduta. Nessun tentativo di firma.");
    }
    const check = await pollAuthorizeCheck(cliente, auth.handle);
    logStep(sessione, "authorize-check", "GET", check.path, null, check.res);
    verifica(check.res, "Conferma mobile non verificata");
    const sad = check.confermato && !check.rifiutato ? check.sad : "";
    if (!sad || Date.now() >= scadenza) {
      return fallisci("Conferma mobile non verificata o scaduta. Nessuna firma eseguita; controllare sul RENTRI.",
        "sign.sadAutorizzazioneNonConfermata");
    }
    sessione.conferma_mobile_at = new Date().toISOString();

    // 9. Firma remota dell'hash
    emit("sign-hash", "Firma remota in corso…");
    const sign = await signHashRemote(cliente, scelta.credentials_id, sad, hash.digest_to_sign, info.info.sign_algo);
    logStep(sessione, "sign-hash", "POST", sign.path, sign.body, sign.res);
    sessione.esito_sign_hash = sign.res.success ? "OK" : `KO ${sign.res.status}`;
    verifica(sign.res, "Firma remota non confermata");
    if (!sign.firma) {
      return fallisci("Firma remota non restituita");
    }

    // 10. Acquisizione firma sul FIR
    emit("acquisizione-firma", "Invio firma al formulario…");
    const acq = await acquisizioneFirma(
      cliente,
      numeroFir,
      info.info.certificato,
      hash.token,
      sign.firma,
      scelta.credentials_id,
      codiceFiscale,
      numIscrSito,
    );
    logStep(sessione, "acquisizione-firma", "POST", acq.path, acq.body, acq.res);
    sessione.esito_acquisizione_firma = acq.res.success ? "ACCETTATA" : `KO ${acq.res.status}`;
    if (!ricevutaFresca(acq.res)) {
      return fallisci("Acquisizione firma non verificata: controllare lo stato ufficiale, non reinviare.");
    }

    // 11. Solo una lettura dell'esito. In caso di 202/pending/errore, stop.
    if (acq.transazione_id) {
      if (isAborted?.()) return fallisci("Firma inviata, esito ancora da verificare. Non reinviare.");
      emit("transazione", "Verifica esito transazione…");
      const t = await pollTransazioneFormulario(cliente, acq.transazione_id);
      logStep(sessione, "transazione-result", "GET", t.path, null, t.res);
      verifica(t.res, "Esito transazione non verificato");
      if (t.errore || !t.completato) {
        return fallisci("Firma trasmessa, esito ancora da verificare sul RENTRI. Non reinviare.");
      }
    } else if (acq.res.status === 202) {
      return fallisci("Firma accettata, ma esito ancora da verificare. Non reinviare.");
    }

    // 12. Rilettura stato finale — unica prova di partenza
    if (isAborted?.()) return fallisci("Firma inviata, esito ancora da verificare. Non reinviare.");
    emit("verifica-finale", "Rilettura FIR dal RENTRI…");
    const finale = await getDettaglioFir(cliente, numeroFir, codiceFiscale, numIscrSito);
    logStep(sessione, "dettaglio-finale", "GET", finale.path, null, finale.res);
    verifica(finale.res, "Stato finale non verificato");
    const statoFinale = statoDalDettaglio(finale.res.data);
    sessione.stato_finale = statoFinale;
    await salvaSessioneFirma(cliente, sessione);

    if (statoFinale !== STATO_PARTITO) {
      return {
        ok: false,
        statoFinale,
        sessione,
        errore: `Firma inviata ma il RENTRI riporta ancora lo stato "${statoFinale || "sconosciuto"}": il FIR non risulta partito.`,
      };
    }

    emit("completato", "FIR firmato e partito (InserimentoAccettazione).");
    return { ok: true, statoFinale, sessione };
  } catch (err) {
    return fallisci(err instanceof XfirError ? err.message : "Sessione interrotta: verificare lo stato ufficiale prima di un nuovo invio.");
  }
}

