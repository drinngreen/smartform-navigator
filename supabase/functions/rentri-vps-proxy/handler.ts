/**
 * Core logic of the rentri-vps-proxy Edge Function.
 * Extracted from index.ts so it can be unit-tested with a mocked fetch,
 * without performing any real call to the RENTRI bridge.
 */

import {
  canonicalizzaPath, chiaveSemantica, creaGateRest, finestraDuplicatoMs, retryAfterDaHeader,
  sha256Hex, stableStringify, ttlLetturaMs,
  type EsitoEntrata, type RentriGate,
  // @ts-ignore Deno requires the .ts extension; the app typecheck (used by the isolated tests) does not allow it.
} from "./gate.ts";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

export interface HandlerOptions {
  /** Injectable fetch (tests pass a mock). Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Bridge base URL override (tests). */
  bridgeUrl?: string;
  /** Bridge key override (tests). Never logged nor returned. */
  bridgeKey?: string;
  /** Gate implementation (tests inject an isolated database). Defaults to the database gate. */
  gate?: RentriGate;
  /** Caller verification override (tests). Never read from request bodies. */
  autentica?: (req: Request) => Promise<boolean>;
  /** Sleep override (tests). */
  dormi?: (ms: number) => Promise<void>;
  /** Audit writer override (tests). */
  traccia?: (row: Record<string, unknown>) => Promise<void>;
  /** Fetch timeout override (tests). */
  timeoutMs?: number;
}

function env(name: string): string | undefined {
  try {
    return (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get(name);
  } catch {
    return undefined;
  }
}

function normalizeBaseUrl(raw: string): string {
  let url = raw.replace(/\/+$/, "");
  if (url.endsWith("/invia-operazione")) url = url.replace(/\/invia-operazione$/, "");
  return url;
}

function isConnectivityError(message: string): boolean {
  return /No route to host|Connection timed out|tcp connect error|Connection refused|client error \(Connect\)|network|aborted|timeout/i.test(
    message,
  );
}

/* ── Mappature tenant ── */

const COMPANY_ALIAS: Record<string, string> = {
  global: "GLOBAL", globalreco: "GLOBALRECO",
  multy: "MULTY", multyproget: "MULTYPROGET",
  niyol: "NIYOL",
};

const ISSUER_MAP: Record<string, string> = {
  global: "08934760961", globalreco: "08934760961",
  multy: "12347770013", multyproget: "12347770013",
  niyol: "09879800010",
};

/**
 * Alias verso la chiave di configurazione: il bridge espone `multyproget`,
 * ma la configurazione (unit id, registro, blocchi) è censita sotto `multy`.
 * Nessun valore viene inventato: si riusa esclusivamente quello di `multy`.
 */
const CONFIG_KEY_ALIAS: Record<string, string> = {
  multyproget: "multy",
  globalreco: "global",
};

export function configKey(cliente: string): string {
  const n = norm(cliente);
  return CONFIG_KEY_ALIAS[n] ?? n;
}

const UNIT_ID_MAP: Record<string, string> = {
  global: "OP2501RMK022692-TO0001",
  multy: "OP2501XMQ021914-TO0001",
  niyol: "OP2501SXW021767-TO0001",
};

/**
 * Registri RENTRI attivi per unità locale (dati ufficiali forniti dall'operatore).
 * La chiave è la config key (multy | niyol | global).
 */
export const REGISTRIES: Record<string, { id: string; nome: string; tipo: string }[]> = {
  multy: [
    { id: "RAH20NP7O40", nome: "Registro Impianto / Produttore", tipo: "IMPIANTO" },
    { id: "RQCTGTP7NT0", nome: "Registro Trasporto (Conto Proprio)", tipo: "TRASPORTO" },
    { id: "RQEL39R7NS0", nome: "Registro Intermediario", tipo: "INTERMEDIARIO" },
  ],
  niyol: [
    { id: "RTR31497PX0", nome: "Registro Trasporto", tipo: "TRASPORTO" },
  ],
  global: [
    { id: "R6QSWHZ6HJV", nome: "Registro Global Reco", tipo: "IMPIANTO" },
  ],
};

const REGISTRY_ID_MAP: Record<string, string | null> = {
  global: REGISTRIES.global[0].id,
  multy: REGISTRIES.multy[0].id,
  niyol: REGISTRIES.niyol[0].id,
};

/** Registro effettivo: `payload.registro_id` se valido per il cliente, altrimenti il default. */
export function resolveRegistryId(cliente: string, payload: Record<string, unknown>): string {
  const key = configKey(cliente);
  const requested = String(payload?.registro_id ?? payload?.registro ?? "").trim();
  const list = REGISTRIES[key] ?? [];
  if (requested && list.some((r) => r.id === requested)) return requested;
  return REGISTRY_ID_MAP[key] ?? "";
}


const BLOCK_CODES: Record<string, { code: string; sito: string | null }[]> = {
  global: [
    { code: "FMGWB", sito: "TO0001" }, { code: "SKKZR", sito: "TO0001" },
    { code: "XNQLK", sito: "MI0001" }, { code: "GPFMK", sito: null },
  ],
  multy: [
    { code: "ZRZXR", sito: "TO0001" }, { code: "FRVKM", sito: null },
  ],
  niyol: [
    { code: "BPJMG", sito: "TO0001" }, { code: "DGXYQ", sito: null },
  ],
};

const CLIENTE_RETRY_MAP: Record<string, string[]> = {
  global: ["global", "globalreco"], globalreco: ["globalreco", "global"],
  multy: ["multy", "multyproget"], multyproget: ["multyproget", "multy"],
  niyol: ["niyol"],
};

/* ── Helpers ── */

export function norm(cliente: string): string { return String(cliente ?? "").trim().toLowerCase(); }

function normalizePayload(p: unknown): Record<string, unknown> {
  return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
}

function parseBody(text: string): unknown {
  try { return text ? JSON.parse(text) : {}; } catch { return { raw: text }; }
}

export function extractMsg(d: unknown): string {
  if (!d || typeof d !== "object") return "";
  const r = d as Record<string, unknown>;
  const m = r.messaggio ?? r.message ?? r.error;
  if (typeof m === "string" && m.trim()) return m;
  const modelState = r.model_state;
  if (!modelState || typeof modelState !== "object" || Array.isArray(modelState)) return "";
  return Object.entries(modelState as Record<string, unknown>)
    .flatMap(([field, value]) => (Array.isArray(value) ? value : [value])
      .map((message) => `${field}: ${String(message ?? "")}`))
    .filter(Boolean)
    .join("; ");
}

function getCandidates(c: string): string[] {
  const n = norm(c);
  return [...new Set((CLIENTE_RETRY_MAP[n] ?? [n]).map(norm).filter(Boolean))];
}

function normalizeMethod(value: unknown): "GET" | "POST" | null {
  const method = String(value ?? "").trim().toUpperCase();
  return method === "GET" || method === "POST" ? method : null;
}

function normalizePath(value: unknown): string | null {
  const path = String(value ?? "").trim();
  if (!path) return null;
  return path.startsWith("/") ? path : `/${path}`;
}

/* ── Routing: mappa tipo_operazione → path + method RENTRI ── */

export interface RouteInfo {
  method: "GET" | "POST";
  path: string;
  /** Path alternativi da provare solo se RENTRI risponde 404 sul path principale. */
  altPaths?: string[];
}


function formatProgressivo(value: unknown): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  return /^\d+$/.test(raw) ? raw.padStart(6, "0") : raw;
}

export function resolveRoute(
  tipo: string,
  cliente: string,
  payload: Record<string, unknown>,
): RouteInfo {
  const key = configKey(cliente);
  const issuer = ISSUER_MAP[norm(cliente)] ?? "";
  const unitId = String(payload.num_iscr_sito ?? UNIT_ID_MAP[key] ?? "");
  const registryId = resolveRegistryId(cliente, payload);
  const blocks = BLOCK_CODES[key] ?? [];
  const codiceBlocco = String(payload.codice_blocco ?? payload.blocco ?? blocks[0]?.code ?? "");
  const progressivo = formatProgressivo(payload.progressivo);
  const uuidFir = String(payload.uuid_fir ?? "");
  const txnId = String(payload.transazione_id ?? "");
  const numeroFir = String(payload.numero_fir ?? "");

  switch (tipo) {
    case "LISTA_BLOCCHI":
      return { method: "GET", path: `/vidimazione-formulari/v1.0?identificativo=${issuer}` };
    case "VIDIMAZIONE":
      return { method: "POST", path: `/vidimazione-formulari/v1.0/${codiceBlocco}` };
    case "LOTTO":
      return { method: "GET", path: `/vidimazione-formulari/v1.0/${codiceBlocco}/${progressivo}` };
    case "LOTTO_PDF":
      return { method: "GET", path: `/vidimazione-formulari/v1.0/${codiceBlocco}/${progressivo}/pdf` };
    case "FIR_EMISSIONE":
      return { method: "POST", path: `/formulari/v1.0` };
    case "DETTAGLIO_FIR":
      return { method: "GET", path: `/formulari/v1.0/${uuidFir}` };
    case "RICERCA_FIR":
      return {
        method: "GET",
        path: `/formulari/v1.0?numeroFir=${encodeURIComponent(numeroFir)}&identificativo_soggetto=${issuer}`,
      };
    case "LISTA_FIR_SOGGETTO": {
      const params = new URLSearchParams();
      params.set("identificativo_soggetto", issuer);
      if (unitId) params.set("num_iscr_sito", unitId);
      const dal = String(payload.data_da ?? "");
      const al = String(payload.data_a ?? "");
      if (dal) params.set("dataEmissioneDa", dal);
      if (al) params.set("dataEmissioneA", al);
      return { method: "GET", path: `/formulari/v1.0?${params.toString()}` };
    }
    case "REGISTRO":
      return { method: "POST", path: `/dati-registri/v1.0/operatore/${registryId}/movimenti` };
    case "RICERCA_MOVIMENTI": {
      const da = String(payload.data_da ?? "");
      const a = String(payload.data_a ?? "");
      return {
        method: "GET",
        path: `/dati-registri/v1.0/operatore/${registryId}/movimenti?dataRegistrazioneDa=${da}&dataRegistrazioneA=${a}`,
      };
    }
    case "TRANSAZIONE_REGISTRO":
      return {
        method: "GET",
        path: `/dati-registri/v1.0/operatore/${registryId}/transazioni/${txnId}`,
        altPaths: [`/dati-registri/v1.0/operatore/${registryId}/transazione/${txnId}`],
      };
    case "TRANSAZIONE_FIR":
      return {
        method: "GET",
        path: `/formulari/v1.0/transazioni/${txnId}`,
        altPaths: [`/formulari/v1.0/transazione/${txnId}`],
      };
    case "TRANSAZIONE_VIDIMAZIONE":
      return {
        method: "GET",
        path: `/vidimazione-formulari/v1.0/transazioni/${txnId}`,
        altPaths: [
          `/vidimazione-formulari/v1.0/transazione/${txnId}`,
          ...(codiceBlocco
            ? [
              `/vidimazione-formulari/v1.0/${codiceBlocco}/transazioni/${txnId}`,
              `/vidimazione-formulari/v1.0/${codiceBlocco}/transazione/${txnId}`,
            ]
            : []),
          `/vidimazione-formulari/v1.0/transazioni/${txnId}/esito`,
          `/formulari/v1.0/transazioni/${txnId}`,
          `/formulari/v1.0/transazione/${txnId}`,

        ],
      };


    case "FIRMA_RICEZIONE": {
      const fir = numeroFir || uuidFir;
      const params = new URLSearchParams();
      params.set("identificativo_soggetto", issuer);
      if (unitId) params.set("num_iscr_sito", unitId);
      return {
        method: "POST",
        path: `/formulari/v1.0/${encodeURIComponent(fir)}/accettazione?${params.toString()}`,
      };
    }
    default:
      return { method: "POST", path: `/invia-operazione` };
  }
}

/* ── Build upstream body ── */

export function buildUpstreamBody(
  cliente: string,
  tipoOp: string,
  payload: unknown,
  route: RouteInfo,
) {
  const n = norm(cliente);
  const key = configKey(n);
  const company = COMPANY_ALIAS[n] ?? n.toUpperCase();
  const issuer = ISSUER_MAP[n] ?? "";
  const unitId = UNIT_ID_MAP[key] ?? "";
  const safe = normalizePayload(payload);

  let codiceBlocco = safe.codice_blocco ?? safe.blocco ?? null;
  let numIscrSito = safe.num_iscr_sito ?? null;

  if (!codiceBlocco && (tipoOp === "VIDIMAZIONE" || tipoOp === "LOTTO" || tipoOp === "LOTTO_PDF")) {
    const blocks = BLOCK_CODES[key] ?? [];
    if (blocks.length > 0) {
      codiceBlocco = blocks[0].code;
      numIscrSito = numIscrSito ?? blocks[0].sito;
    }
  }

  // Il RENTRI vuole le registrazioni di registro come ARRAY alla radice del corpo:
  // l'involucro { movimenti: [...] } veniva rifiutato con `movimenti: sys.invalid`.
  const corpoRegistro =
    tipoOp === "REGISTRO" && Array.isArray(safe.movimenti) ? safe.movimenti : null;

  const qRaw = safe.quantita ?? safe.quantity ?? safe.qty;
  const qty = typeof qRaw === "number" ? qRaw : Number(qRaw);
  const qtyFields = Number.isFinite(qty) && qty > 0 ? { quantita: qty, quantity: qty } : {};

  return {
    // il bridge espone il tenant come `multyproget`: si mantiene invariato
    cliente: n,
    company,
    issuer,
    tipo_operazione: tipoOp,
    rentri_method: route.method,
    rentri_path: route.path,
    codice_blocco: codiceBlocco,
    num_iscr_sito: numIscrSito ?? unitId,
    progressivo: safe.progressivo ?? null,
    registro_id: resolveRegistryId(n, safe),

    identificativo: safe.identificativo ?? issuer,
    // RENTRI accetta anche corpi array (es. registrazioni di registro): non vanno normalizzati a oggetto
    payload: corpoRegistro ?? (Array.isArray(payload) || typeof payload === "string" ? payload : safe),
    dati_inviati: corpoRegistro ?? (Array.isArray(payload) || typeof payload === "string" ? payload : safe),

    ...qtyFields,
  };
}

/* ── Handler ── */

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/** Codice errore stabile e non sensibile, derivato dallo status HTTP. */
export function errorCodeForStatus(status: number): string {
  if (status === 400) return "BAD_REQUEST";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "OPERAZIONE_DUPLICATA";
  if (status === 423) return "RENTRI_LOCKED";
  if (status === 422) return "INVALID_DATA";
  if (status === 429) return "RATE_LIMITED";
  if (status === 502 || status === 503 || status === 504) return "BRIDGE_UNAVAILABLE";
  if (status >= 500) return "BRIDGE_ERROR";
  if (status >= 400) return "CLIENT_ERROR";
  return "OK";
}

/** Rimuove eventuali tracce di segreti/stack trace dai messaggi propagati alla UI. */
export function sanitizeMessage(raw: string, secret?: string): string {
  let out = String(raw ?? "").split("\n")[0].slice(0, 500);
  if (secret) out = out.split(secret).join("***");
  return out
    .replace(/x-bridge-key\s*[:=]\s*\S+/gi, "x-bridge-key: ***")
    .replace(
      /(authorization|password|passphrase|apikey|api_key|token)\s*[:=]\s*(bearer\s+)?\S+/gi,
      "$1: ***",
    )
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, "bearer ***");
}


/** Estrae il transaction id dalla risposta RENTRI/bridge, con i nomi usati dai vari endpoint. */
export function extractTransazioneId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const direct = r.transazione_id ?? r.transazioneId ?? r.identificativo_transazione ?? r.id_transazione;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const nested = r.data ?? r.risposta ?? r.result;
  if (nested && typeof nested === "object") return extractTransazioneId(nested);
  return null;
}

export function extractIdentificativoRentri(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const r = data as Record<string, unknown>;
  const direct = r.identificativo ?? r.numero_fir ?? r.numeroFir ?? r.uuid_fir ?? r.uuid;
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const nested = r.data ?? r.risposta ?? r.result;
  if (nested && typeof nested === "object") return extractIdentificativoRentri(nested);
  return null;
}

/* ── Gate centrale ──
 * Nessun tentativo fisico parte senza il via libera del database (scripts/sql/rentri-gate.sql):
 * sospensione per issuer, frequenza, concorrenza, letture identiche e doppioni sono decisi lì,
 * in modo atomico per tutti i PC, le funzioni e i controlli programmati.
 * Lo stato di un issuer non è mai leggibile né modificabile dal corpo della richiesta. */

const NOME_ISSUER: Record<string, string> = {
  "12347770013": "Multyproget", "09879800010": "Niyol", "08934760961": "Global Reco",
};

/** Issuer of a client alias; null for an unknown client (never forwarded). */
export function issuerDi(cliente: string): string | null {
  return ISSUER_MAP[norm(cliente)] ?? null;
}

interface NonInviata {
  status: number; code: string; origine: string; error: string;
  retryMs?: number | null; data?: Record<string, unknown>; attempts?: unknown[];
}

/** Esito operativo «non inviato»: trasporto 200, stato nel corpo, mai un retry automatico. */
function nonInviata(o: NonInviata): Response {
  return json({
    success: false, status: o.status, mode: "real", error_code: o.code, error: o.error,
    origine_blocco: o.origine, sent_to_bridge: false, riprovabile: "manuale",
    ...(o.retryMs != null ? { retry_after_ms: o.retryMs } : {}),
    data: { sent_to_bridge: false, origine_blocco: o.origine, ...(o.data ?? {}) },
    attempts: o.attempts ?? [],
  }, 200);
}

function minuti(ms: number): number { return Math.max(1, Math.ceil(ms / 60000)); }

function rispostaGate(e: EsitoEntrata, issuer: string, metodo: string, attempts: unknown[]): Response {
  const nome = NOME_ISSUER[issuer] ?? issuer;
  switch (e.esito) {
    case "sospeso":
      return nonInviata({
        status: 423, code: "RENTRI_LOCKED", origine: "sospensione", attempts,
        error: `Collegamento RENTRI ${nome} sospeso: nessun tentativo viene inoltrato. La ripresa non avviene da sola: richiede lo sblocco autorizzato dopo la conferma di ripristino dal RENTRI.`,
        data: { rentri_locked: true, in_pausa: true, sospensione_manuale: true, origine_sospensione: e.origine ?? "manuale" },
      });
    case "pausa":
      return nonInviata({
        status: 429, code: "RATE_LIMITED", origine: "rentri_429", retryMs: e.riprova_tra_ms ?? null, attempts,
        error: `Il RENTRI ha chiesto di rallentare ${nome}: nessuna richiesta parte per circa ${minuti(e.riprova_tra_ms ?? 0)} minuti. Riprovare a mano dopo l'attesa, senza insistere.`,
        data: { in_pausa: true, rate_limited: true },
      });
    case "automatiche_ferme":
      return nonInviata({
        status: 429, code: "AUTOMATICHE_FERME", origine: "gate_locale", attempts,
        error: `Letture automatiche ${nome} ferme: si lavora solo con richieste manuali finché non vengono riattivate.`,
        data: { automatiche_ferme: true },
      });
    case "occupato":
    case "in_corso":
      return nonInviata({
        status: 429, code: "GATE_OCCUPATO", origine: "gate_locale", retryMs: e.riprova_tra_ms ?? 2000, attempts,
        error: "Richiesta non inviata: altre richieste RENTRI sono in corso e il programma le distanzia per prudenza. Riprovare a mano fra qualche secondo.",
        data: { gate_occupato: true },
      });
    case "duplicato_in_corso":
      return nonInviata({
        status: 409, code: "OPERAZIONE_IN_CORSO", origine: "operazione_duplicata", attempts,
        error: "Questa operazione è già in corso (da questo o da un altro PC): non viene inviata una seconda volta. Attendere l'esito.",
        data: { duplicato: true, in_corso: true, fingerprint: e.fingerprint ?? null },
      });
    case "da_verificare":
      return nonInviata({
        status: 409, code: "OPERAZIONE_DA_VERIFICARE", origine: "operazione_da_verificare", attempts,
        error: "Un invio precedente di questa operazione non ha avuto un esito certo (tempo scaduto o errore del servizio): potrebbe essere già stato registrato dal RENTRI. Verificare sul RENTRI prima di qualsiasi reinvio; lo sblocco è una procedura amministrativa.",
        data: { da_verificare: true, esito_incerto: true, fingerprint: e.fingerprint ?? null, dal: e.dal ?? null, stesso_payload: e.stesso_payload ?? null },
      });
    case "sconosciuto":
      return nonInviata({
        status: 422, code: "INVALID_DATA", origine: "issuer_sconosciuto", attempts,
        error: "Società non riconosciuta dal controllo RENTRI: richiesta non inviata.",
      });
    default:
      console.error(`[rentri-vps] gate non disponibile (${metodo}): ${e.dettaglio ?? e.esito}`);
      return nonInviata({
        status: 503, code: "GATE_NON_DISPONIBILE", origine: "gate_non_disponibile", attempts,
        error: "Controllo di sicurezza RENTRI non disponibile: per prudenza la richiesta non è stata inviata. Riprovare a mano fra poco.",
      });
  }
}

/** Errori di rete che provano che la richiesta non è mai partita (nessun rischio di doppio invio). */
function certamenteNonInviata(message: string): boolean {
  return /Connection refused|No route to host|tcp connect error|dns error|failed to lookup|client error \(Connect\)/i.test(message)
    && !/aborted|timeout|timed out/i.test(message);
}

/** Verifica del chiamante: chiave di servizio (funzioni e controlli programmati) oppure utente con sessione valida. */
const sessioniValide = new Map<string, number>();
async function chiamanteAutorizzato(req: Request, fetchImpl: typeof fetch): Promise<boolean> {
  const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return false;
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  if (serviceKey && token === serviceKey) return true;
  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY") ?? env("SUPABASE_PUBLISHABLE_KEY");
  if (!url || !anon) return false;
  const impronta = await sha256Hex(token);
  const fino = sessioniValide.get(impronta);
  if (fino && fino > Date.now()) return true;
  try {
    const res = await fetchImpl(`${url}/auth/v1/user`, {
      headers: { apikey: anon, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => null) as { id?: string } | null;
    if (!res.ok || !body?.id) return false;
    if (sessioniValide.size > 500) sessioniValide.clear();
    sessioniValide.set(impronta, Date.now() + 60_000);
    return true;
  } catch {
    return false;
  }
}

/** Tracciamento obbligatorio: best-effort, non deve mai bloccare l'operazione RENTRI. */
async function tracciaOperazione(
  fetchImpl: typeof fetch,
  row: Record<string, unknown>,
): Promise<void> {
  try {
    const url = env("SUPABASE_URL");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return;
    await fetchImpl(`${url}/rest/v1/rentri_operazioni`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Prefer: "return=minimal",
      },
      body: JSON.stringify(row),
    });
  } catch (err) {
    console.warn("[rentri-vps] tracciamento non riuscito:", err instanceof Error ? err.message : String(err));
  }
}

export async function handleRentriProxy(req: Request, options: HandlerOptions = {}): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const autorizzato = await (options.autentica ? options.autentica(req) : chiamanteAutorizzato(req, fetchImpl));
  if (!autorizzato) {
    return json({ success: false, status: 401, error_code: errorCodeForStatus(401), error: "Accesso richiesto", sent_to_bridge: false }, 401);
  }
  const bridgeBase = options.bridgeUrl ?? env("RENTRI_BRIDGE_URL") ?? "https://rentri-bridge.dragonrifiuti.space";
  const bridgeKey = options.bridgeKey ?? env("RENTRI_BRIDGE_KEY") ?? "";
  const timeoutMs = options.timeoutMs ?? Number(env("RENTRI_VPS_TIMEOUT_MS") ?? 55000);
  const bridgeUrl = normalizeBaseUrl(bridgeBase);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ success: false, status: 400, error: "Body JSON non valido" }, 400);
  }

  const { cliente, tipo_operazione, payload, rentri_method, rentri_path, dry_run } = body as {
    cliente?: string; tipo_operazione?: string; payload?: unknown;
    rentri_method?: unknown; rentri_path?: unknown; dry_run?: unknown;
  };
  const isDryRun = dry_run === true || dry_run === "true";
  const directMethod = normalizeMethod(rentri_method);
  const directPath = normalizePath(rentri_path);
  const hasDirectRoute = Boolean(directMethod && directPath);

  if (!norm(cliente ?? "") || (!hasDirectRoute && !String(tipo_operazione ?? "").trim())) {
    return json(
      {
        success: false,
        status: 400,
        mode: isDryRun ? "dry_run" : "real",
        error_code: errorCodeForStatus(400),
        error: "cliente e tipo_operazione oppure rentri_method/rentri_path sono obbligatori",
        validation: {
          cliente_presente: Boolean(norm(cliente ?? "")),
          route_presente: hasDirectRoute || Boolean(String(tipo_operazione ?? "").trim()),
        },
      },
      400,
    );
  }

  const tipoOp = String(tipo_operazione ?? (hasDirectRoute ? "CUSTOM" : "")).trim().toUpperCase();
  const candidates = getCandidates(cliente!);
  // Gli alias identificano lo stesso issuer: non ripetere una richiesta fallita su un altro alias.

  /* ── DRY RUN: nessuna fetch esterna, nessuna scrittura DB ── */
  if (isDryRun) {
    const primary = candidates[0];
    const safePayload = normalizePayload(payload);
    const route = hasDirectRoute
      ? { method: directMethod!, path: directPath! }
      : resolveRoute(tipoOp, primary, safePayload);
    const upstream = buildUpstreamBody(primary, tipoOp, payload, route);
    const key = configKey(primary);

    const clienteRiconosciuto = Boolean(ISSUER_MAP[norm(primary)]);
    const preview = {
      cliente: upstream.cliente,
      config_key: key,
      tipo_operazione: tipoOp,
      rentri_method: route.method,
      rentri_path: route.path,
      has_num_iscr_sito: Boolean(upstream.num_iscr_sito),
      has_issuer: Boolean(upstream.issuer),
      has_registry_id: Boolean(REGISTRY_ID_MAP[key]),
      has_codice_blocco: Boolean(upstream.codice_blocco),
      blocchi_configurati: (BLOCK_CODES[key] ?? []).length,
      bridge_key_configurata: Boolean(bridgeKey),
      bridge_endpoint: `${bridgeUrl}/invia-operazione`,
    };

    const validation = {
      cliente_riconosciuto: clienteRiconosciuto,
      route_valida: Boolean(route.path && route.path !== "/invia-operazione"),
      num_iscr_sito_presente: preview.has_num_iscr_sito,
      registro_presente: preview.has_registry_id,
      blocco_presente: preview.has_codice_blocco,
    };
    const errori: string[] = [];
    if (!clienteRiconosciuto) errori.push("Cliente non riconosciuto nella configurazione");
    if (!validation.route_valida) errori.push("Tipo operazione o path RENTRI non risolvibile");
    if (!validation.num_iscr_sito_presente) errori.push("num_iscr_sito non configurato");
    if (!preview.bridge_key_configurata) errori.push("Chiave del bridge non configurata sul server");

    console.log(
      `[rentri-vps][dry-run] cliente=${preview.cliente}, config_key=${key}, tipo=${tipoOp}, ` +
        `rentri_path=${route.path}, num_iscr_sito=${preview.has_num_iscr_sito ? "present" : "missing"}, ` +
        `bridge_key=${preview.bridge_key_configurata ? "present" : "missing"} — NESSUN INVIO`,
    );

    return json(
      {
        success: errori.length === 0,
        status: errori.length === 0 ? 200 : 422,
        mode: "dry_run",
        dry_run: true,
        sent_to_bridge: false,
        error_code: errori.length === 0 ? null : errorCodeForStatus(422),
        error: errori.length === 0 ? null : errori.join("; "),
        preview,
        validation,
        errori,
      },
      errori.length === 0 ? 200 : 422,
    );
  }


  const dormi = options.dormi ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const traccia = options.traccia ?? ((row: Record<string, unknown>) => tracciaOperazione(fetchImpl, row));
  const gate = options.gate ?? creaGateRest(fetchImpl, env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

  // Isolamento per issuer: gli alias (multy/multyproget, global/globalreco) condividono lo stesso stato.
  const issuer = issuerDi(candidates[0]);
  if (!issuer || candidates.some((c) => issuerDi(c) !== issuer)) {
    return rispostaGate({ esito: "sconosciuto" }, String(issuer ?? ""), "?", []);
  }

  const { priorita: prioritaRichiesta, background, fresco: frescoRichiesto } = body as {
    priorita?: unknown; background?: unknown; fresco?: unknown;
  };
  // Il corpo può solo abbassare la propria priorità o chiedere una lettura non in cache: mai superare il gate.
  const automatica = background === true || prioritaRichiesta === "background";
  const fresco = frescoRichiesto === true;

  const attempts: Array<{
    cliente: string; company: string; status: number; success: boolean;
    message?: string; rentri_path?: string;
  }> = [];

  let primaryStatus = 502;
  let primaryData: unknown = { error: "Nessuna risposta dal bridge RENTRI" };
  let lastStatus = primaryStatus;
  let lastData: unknown = primaryData;

  outer:
  for (let i = 0; i < candidates.length; i++) {
    const cur = candidates[i];
    const safePayload = normalizePayload(payload);
    const baseRoute = hasDirectRoute
      ? { method: directMethod!, path: directPath! }
      : resolveRoute(tipoOp, cur, safePayload);
    const pathsToTry = [baseRoute.path, ...((baseRoute as RouteInfo).altPaths ?? [])];

    for (let p = 0; p < pathsToTry.length; p++) {
      const route: RouteInfo = { method: baseRoute.method, path: pathsToTry[p] };
      const upstream = buildUpstreamBody(cur, tipoOp, payload, route);
      const targetUrl = `${bridgeUrl}/invia-operazione`;
      const isPost = route.method === "POST";
      const canonico = canonicalizzaPath(route.path);
      // Remote signature operations carry short-lived tokens/SAD and signed digests.
      // Keep canonical fingerprint for deduplication, but never retain these secrets
      // in the operation history, cache, database gate receipt or diagnostic paths.
      const sensibileFirma = /^\/ca-rentri\//i.test(canonico) ||
        /^\/formulari\/v1\.0\/[^/?]+\/(hash|acquisizione-firma)(?:\?|$)/i.test(canonico);
      const pathLog = sensibileFirma ? route.path.split("?")[0].replace(/(authorize-check\/)[^/]+/i, "$1[redacted]") : route.path;
      const frescoOperazione = fresco || sensibileFirma;
      const payloadLog = sensibileFirma ? null : upstream.payload ?? null;
      const chiave = await sha256Hex(
        isPost ? `${issuer}\nPOST\n${canonico}\n${stableStringify(upstream.payload)}` : `${issuer}\nGET\n${canonico}`,
      );

      /* ── Via libera del gate: ogni tentativo fisico, anche alternativo, passa da qui ── */
      // Non prenotare partenze future: un 423/429 può arrivare durante l'attesa.
      // Si attende soltanto il DB (mai il bridge) e si richiede un NUOVO via libera
      // immediatamente prima della fetch, così la sospensione viene riletta.
      const budgetAttesa = automatica ? 3_000 : isPost ? 12_000 : 10_000;
      const scadenzaAttesa = Date.now() + budgetAttesa;
      let attesaTotale = 0;
      let letturaGiaInCorso = false;
      let ingresso: EsitoEntrata;
      for (let tentativo = 0; ; tentativo++) {
        ingresso = await gate.entra({
          issuer, metodo: route.method, chiave, path: sensibileFirma ? pathLog : canonico,
          semantica: isPost ? chiaveSemantica(issuer, route.path, upstream.payload) : null,
          tipo: tipoOp, priorita: automatica ? 0 : isPost ? 2 : 1,
          leaseMs: timeoutMs + 10_000, attesaMaxMs: 0, fresco: frescoOperazione,
        });

        if (ingresso.esito === "in_corso") {
          // Una lettura richiesta come fresca non deve riusare una precedente cache,
          // né accodare un secondo accesso identico dopo che il primo termina.
          if (frescoOperazione) break;
          letturaGiaInCorso = true;
        }

        if (ingresso.esito !== "in_corso" && ingresso.esito !== "occupato") break;
        // Se la lettura leader non ha prodotto una cache, non diventare un nuovo
        // leader: evitiamo che cento follower ritentino un errore RENTRI.
        if (letturaGiaInCorso && ingresso.esito === "occupato") break;
        const maxTentativi = letturaGiaInCorso ? 8 : automatica ? 2 : 4;
        const attesa = Math.max(100, Math.ceil(Number(ingresso.riprova_tra_ms ?? 700)));
        if (!Number.isFinite(attesa) || tentativo >= maxTentativi ||
            attesaTotale + attesa > budgetAttesa || Date.now() + attesa > scadenzaAttesa) break;
        attesaTotale += attesa;
        await dormi(attesa);
      }

      if (ingresso.esito === "cache") {
        if (sensibileFirma) return rispostaGate({ esito: "errore_gate" }, issuer, route.method, attempts);
        return json({
          success: true, status: ingresso.http_status ?? 200, mode: "real", error_code: null, data: ingresso.risposta ?? null,
          attempts, sent_to_bridge: false, da_cache: true, letto_il: ingresso.letto_il ?? null,
        }, 200);
      }
      if (ingresso.esito === "duplicato_riuscito") {
        // Ricevuta autentica del primo invio: nessun secondo invio al RENTRI.
        return json({
          success: true, status: ingresso.http_status ?? 200, mode: "real", error_code: null, data: sensibileFirma ? null : ingresso.risposta ?? null,
          attempts, sent_to_bridge: false, duplicato: true, origine_blocco: "operazione_duplicata",
          completata_il: ingresso.completata_il ?? null,
        }, 200);
      }
      if (ingresso.esito !== "ok" || !ingresso.lease) {
        return rispostaGate(ingresso, issuer, route.method, attempts);
      }
      const lease = ingresso.lease;
      // Difesa aggiuntiva contro un gate obsoleto o una cache mancata del leader.
      // La lease è stata appena acquisita ma nessuna fetch è partita: rilasciala
      // come non inviata, senza usare un'autorizzazione differita o ripetere una GET.
      if (Number(ingresso.attendi_ms ?? 0) !== 0 || letturaGiaInCorso) {
        const rilasciata = await gate.esce({ lease, issuer, metodo: route.method, chiave, esito: "non_inviata" });
        return rispostaGate({ esito: rilasciata ? "occupato" : "errore_gate", riprova_tra_ms: 2000 }, issuer, route.method, attempts);
      }

      console.log(
        `[rentri-vps] POST ${targetUrl} — cliente=${upstream.cliente}, company=${upstream.company}, ` +
          `issuer=${upstream.issuer}, tipo=${tipoOp}, rentri_path=${pathLog}, ` +
          `codice_blocco=${upstream.codice_blocco || "N/A"}, bridge_key=${bridgeKey ? "present" : "missing"}` +
          `${ingresso.sonda ? ", SONDA DI RIPRISTINO AUTORIZZATA" : ""}`,
      );

      // Un solo tentativo fisico: dopo un timeout o un errore di rete l'esito remoto è ignoto,
      // quindi nessun secondo invio automatico (né per le POST né per le GET).
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      let text: string;
      try {
        res = await fetchImpl(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(bridgeKey ? { "x-bridge-key": bridgeKey } : {}),
          },
          body: JSON.stringify(upstream),
          signal: controller.signal,
        });
        text = await res.text();
      } catch (fetchErr) {
        const rawMessage = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const message = sensibileFirma ? "Errore di comunicazione durante la firma remota" : sanitizeMessage(rawMessage, bridgeKey);
        const mai = certamenteNonInviata(rawMessage);
        const incerta = isPost && !mai;
        console.error("[rentri-vps] CONNECTIVITY:", message);
        await gate.esce({ lease, issuer, metodo: route.method, chiave, esito: mai ? "non_inviata" : "incerta", motivo: message });
        attempts.push({
          cliente: upstream.cliente, company: upstream.company,
          status: incerta ? 504 : 502, success: false, message, rentri_path: pathLog,
        });
        await traccia({
          cliente: upstream.cliente,
          company: upstream.company,
          registro_id: upstream.registro_id || null,
          tipo_operazione: tipoOp,
          rentri_method: route.method,
          rentri_path: pathLog,
          payload_inviato: payloadLog,
          http_status: incerta ? 504 : 502,
          success: false,
          error_code: incerta ? "ESITO_INCERTO" : errorCodeForStatus(502),
          error_message: message,
          esito_finale: "DA_ANALIZZARE",
        });
        if (incerta) {
          return json({
            success: false, status: 504, mode: "real", error_code: "ESITO_INCERTO",
            error: "Esito non noto: il RENTRI non ha risposto in tempo e l'operazione potrebbe essere già stata registrata. Verificare sul RENTRI prima di qualsiasi reinvio: il programma non la reinvia da solo.",
            data: { error: message, esito_incerto: true, da_verificare: true, fingerprint: chiave },
            esito_incerto: true, sent_to_bridge: true, attempts,
          }, 504);
        }
        return json(
          {
            success: false,
            status: 502,
            mode: "real",
            error_code: errorCodeForStatus(502),
            error: isConnectivityError(rawMessage)
              ? "Bridge RENTRI non raggiungibile o timeout. Puoi continuare a compilare e salvare i FIR localmente."
              : "Errore di comunicazione con il bridge RENTRI",
            data: { error: message, bridge_unreachable: true },
            rentri_offline: true,
            sent_to_bridge: !mai,
            attempts,
          },
          502,
        );
      } finally {
        clearTimeout(timeoutId);
      }

      const data = parseBody(text);
      const msg = extractMsg(data);
      // Il bridge può incapsulare il rifiuto del RENTRI: il blocco dell'issuer vale comunque come 423.
      const corpo = data as Record<string, unknown> | null;
      const statoIncapsulato = Number(corpo?.status ?? corpo?.http_status);
      const bannato = res.status === 423 || statoIncapsulato === 423 || /issuerIsBanned/i.test(text);
      const rallentato = res.status === 429 || statoIncapsulato === 429;
      const status = bannato ? 423 : rallentato ? 429 : res.status;
      const ok = res.ok && !bannato && !rallentato;
      const retryAfter = retryAfterDaHeader(res.headers?.get?.("retry-after") ?? null)
        ?? (Number.isFinite(Number(corpo?.retry_after)) && Number(corpo?.retry_after) > 0 ? Number(corpo?.retry_after) * 1000 : null);

      const uscitaRegistrata = await gate.esce({
        lease, issuer, metodo: route.method, chiave, esito: "risposta", httpStatus: status,
        risposta: ok && !sensibileFirma ? data : null,
        ttlMs: !ok ? 0 : isPost ? finestraDuplicatoMs(route.path, status) : sensibileFirma ? 0 : ttlLetturaMs(route.path),
        retryAfterMs: retryAfter, motivo: sensibileFirma ? "Firma remota: HTTP " + status : sanitizeMessage(msg || text.slice(0, 200), bridgeKey),
      });

      attempts.push({
        cliente: upstream.cliente,
        company: upstream.company,
        status,
        success: ok,
        rentri_path: pathLog,
        ...(msg && !sensibileFirma ? { message: msg } : {}),
      });

      lastStatus = status;
      lastData = data;
      if (i === 0 && p === 0) { primaryStatus = status; primaryData = data; }

      console.log(`[rentri-vps] Risposta bridge: status=${status}, cliente=${upstream.cliente}, rentri_path=${pathLog}`);

      const transazioneId = extractTransazioneId(data);
      await traccia({
        cliente: upstream.cliente,
        company: upstream.company,
        registro_id: upstream.registro_id || null,
        tipo_operazione: tipoOp,
        rentri_method: route.method,
        rentri_path: pathLog,
        payload_inviato: payloadLog,
        risposta: sensibileFirma ? null : data ?? null,
        transazione_id: transazioneId,
        identificativo_rentri: extractIdentificativoRentri(data),
        http_status: status,
        success: ok,
        error_code: ok ? null : errorCodeForStatus(status),
        error_message: ok ? null : sensibileFirma ? "Firma remota: HTTP " + status : sanitizeMessage(msg, bridgeKey) || null,
        // 202 Accepted non è un successo finale: resta in verifica finché non si controlla il listato
        esito_finale: !ok ? "DA_ANALIZZARE" : status === 202 || transazioneId ? "IN_VERIFICA" : "CONFERMATO",
      });

      if (ok) {
        // Non perdere una ricevuta reale (soprattutto POST/202) se il DB del gate
        // non ha risposto: non trasformarla in un errore che induca un reinvio.
        return json({ success: true, status, mode: "real", error_code: null, data, attempts, sent_to_bridge: true, da_cache: false,
          ...(uscitaRegistrata ? {} : { gate_esito_non_registrato: true }),
        }, status);
      }

      // Blocco dell'issuer (423 sys.issuerIsBanned): l'issuer resta sospeso finché un operatore
      // autorizzato non lo sblocca dopo la conferma del RENTRI. Nessuna ripresa a tempo.
      if (status === 423) {
        console.warn("[rentri-vps] 423 RENTRI: issuer sospeso fino a sblocco autorizzato");
        return json({
          success: false, status: 423, mode: "real", error_code: "RENTRI_LOCKED",
          error: uscitaRegistrata
            ? `Il RENTRI ha bloccato le richieste di ${NOME_ISSUER[issuer] ?? issuer} (423). La ripresa richiede lo sblocco autorizzato dopo la conferma di ripristino dal RENTRI.`
            : `Il RENTRI ha risposto 423, ma il database non ha confermato la registrazione della sospensione di ${NOME_ISSUER[issuer] ?? issuer}. Non riprovare: segnalare subito all'assistenza.`,
          data: { rentri_locked: true, in_pausa: false, rentri_response: data }, origine_blocco: "rentri_423",
          attempts, sent_to_bridge: true, ...(uscitaRegistrata ? {} : { gate_esito_non_registrato: true }),
        }, 423);
      }

      // 429: il RENTRI chiede di rallentare. Pausa per tutto l'issuer, nessun percorso alternativo.
      if (status === 429) {
        return json({
          success: false, status: 429, mode: "real", error_code: "RATE_LIMITED",
          error: uscitaRegistrata
            ? `Il RENTRI ha chiesto di rallentare (429): pausa di circa ${minuti(retryAfter ?? 900_000)} minuti e letture automatiche ferme.`
            : "Il RENTRI ha risposto 429, ma il database non ha confermato la pausa. Non riprovare: segnalare subito all'assistenza.",
          data: { rate_limited: true, rentri_response: data }, origine_blocco: "rentri_429",
          retry_after_ms: Math.min(Math.max(retryAfter ?? 900_000, 60_000), 86_400_000), attempts, sent_to_bridge: true,
          ...(uscitaRegistrata ? {} : { gate_esito_non_registrato: true }),
        }, 429);
      }

      // 404 su una lettura: il path alternativo può essere quello corretto (passa anch'esso dal gate).
      if (uscitaRegistrata && !isPost && status === 404 && p < pathsToTry.length - 1) {
        console.warn(`[rentri-vps] 404 su ${route.path} → provo path alternativo`);
        continue;
      }

      if (status === 404 && pathsToTry.length > 1) {
        // Tutti i path hanno risposto 404: riporto l'ultimo esito come primario.
        primaryStatus = status;
        primaryData = data;
      }

      // Non ripetere una richiesta fallita su un altro alias dello stesso issuer,
      // neppure per le GET dopo un 5xx. Resta il solo 404 su un path distinto.
      break outer;
    }

  }

  // Errore 4xx/5xx del bridge: stesso status HTTP verso il chiamante.
  const outStatus = primaryStatus >= 400 && primaryStatus <= 599 ? primaryStatus : 502;
  const metodoPrincipale = hasDirectRoute
    ? directMethod
    : resolveRoute(tipoOp, candidates[0], normalizePayload(payload)).method;
  const incertoPost = metodoPrincipale === "POST" && primaryStatus >= 500;
  return json(
    {
      success: false,
      status: primaryStatus,
      mode: "real",
      error_code: errorCodeForStatus(primaryStatus),
      error: sanitizeMessage(
        extractMsg(primaryData) || `Il bridge RENTRI ha risposto con errore HTTP ${primaryStatus}`,
        bridgeKey,
      ) + (incertoPost ? " — Esito non certo: verificare sul RENTRI prima di qualsiasi reinvio." : ""),
      data: primaryData,
      attempts,
      sent_to_bridge: true,
      ...(incertoPost ? { esito_incerto: true } : {}),
      fallback_last_status: lastStatus,
      fallback_last_data: lastData,
    },

    outStatus,
  );
}

