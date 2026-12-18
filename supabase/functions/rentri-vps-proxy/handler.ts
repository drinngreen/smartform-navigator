/**
 * Core logic of the rentri-vps-proxy Edge Function.
 * Extracted from index.ts so it can be unit-tested with a mocked fetch,
 * without performing any real call to the RENTRI bridge.
 */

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
  /** Server-side suspension override for isolated tests; never read from request bodies. */
  issuerSospesi?: readonly string[];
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
  if (status === 423) return "RENTRI_LOCKED";
  if (status === 422) return "INVALID_DATA";
  if (status === 429) return "RATE_LIMITED";
  if (status === 502 || status === 503 || status === 504) return "BRIDGE_UNAVAILABLE";
  if (status >= 500) return "BRIDGE_ERROR";
  if (status >= 400) return "CLIENT_ERROR";
  return "OK";
}

/** Attesa consigliata dopo un blocco temporaneo del RENTRI (423), in ms. */
export function retryAfterMs(headerValue?: string | null): number {
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 6 * 60 * 60 * 1000);
  // Default: 10 minuti, il ban WAF tipico del RENTRI dura di più ma un nuovo
  // tentativo troppo presto allunga il blocco.
  return 10 * 60 * 1000;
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

/* ── Pausa dopo un blocco del RENTRI (423 sys.issuerIsBanned) ──
 * Dopo un 423 nessuna richiesta della stessa società raggiunge il RENTRI per
 * PAUSA_BLOCCO_RENTRI_MS: ogni tentativo durante il blocco rischia di allungarlo.
 * La pausa vale per tutti i PC: è letta dal diario rentri_operazioni e tenuta
 * in memoria. Le richieste fermate qui NON vengono scritte nel diario,
 * altrimenti la pausa si rinnoverebbe da sola. */
// Explicit stop requested on 17/12/2026: no timed or caller-driven resumption.
export const ISSUER_SOSPESI: readonly string[] = ["12347770013"];
export const PAUSA_BLOCCO_RENTRI_MS = 15 * 60 * 1000;
const blocchiInMemoria = new Map<string, number>();

/** Solo per i test: dimentica i blocchi tenuti in memoria. */
export function azzeraBlocchiRentri(): void { blocchiInMemoria.clear(); }

/** Millisecondi di pausa ancora da attendere dato l'istante dell'ultimo 423. */
export function pausaResiduaMs(ultimo423Ms: number | null | undefined, adessoMs: number): number {
  if (!ultimo423Ms || !Number.isFinite(ultimo423Ms)) return 0;
  return Math.max(0, ultimo423Ms + PAUSA_BLOCCO_RENTRI_MS - adessoMs);
}

function societaConStessoIssuer(cliente: string): string[] {
  const issuer = ISSUER_MAP[norm(cliente)];
  if (!issuer) return [];
  return Object.keys(ISSUER_MAP)
    .filter((k) => ISSUER_MAP[k] === issuer)
    .map((k) => COMPANY_ALIAS[k])
    .filter(Boolean);
}

async function leggiPausaResidua(fetchImpl: typeof fetch, cliente: string): Promise<number> {
  const issuer = ISSUER_MAP[norm(cliente)] ?? norm(cliente);
  const adesso = Date.now();
  const inMemoria = pausaResiduaMs(blocchiInMemoria.get(issuer), adesso);
  if (inMemoria > 0) return inMemoria;
  try {
    const url = env("SUPABASE_URL");
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    const societa = societaConStessoIssuer(cliente);
    if (!url || !serviceKey || societa.length === 0) return 0;
    const da = new Date(adesso - PAUSA_BLOCCO_RENTRI_MS).toISOString();
    const query = `select=created_at&http_status=eq.423&company=in.(${societa.join(",")})` +
      `&created_at=gte.${encodeURIComponent(da)}&order=created_at.desc&limit=1`;
    const res = await fetchImpl(`${url}/rest/v1/rentri_operazioni?${query}`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    if (!res.ok) { await res.text().catch(() => ""); return 0; }
    const righe = (await res.json()) as Array<{ created_at?: string }>;
    const ultimo = righe?.[0]?.created_at ? Date.parse(righe[0].created_at) : null;
    const residua = pausaResiduaMs(ultimo, adesso);
    if (residua > 0 && ultimo) blocchiInMemoria.set(issuer, ultimo);
    return residua;
  } catch (err) {
    // Se il diario non risponde non fermo il lavoro: si procede come prima.
    console.warn("[rentri-vps] lettura pausa blocco non riuscita:", err instanceof Error ? err.message : String(err));
    return 0;
  }
}

function rispostaRentriBloccato(attesa: number, attempts: unknown[], inPausa: boolean): Response {
  const minuti = Math.max(1, Math.ceil(attesa / 60000));
  return json(
    {
      success: false,
      status: 423,
      mode: "real",
      error_code: "RENTRI_LOCKED",
      error: `Il RENTRI ha temporaneamente bloccato le richieste da questo sistema. Riprovare fra circa ${minuti} minuti, senza insistere: ogni tentativo durante il blocco lo allunga. Si può continuare a lavorare in locale o con il formulario cartaceo.`,
      data: { rentri_locked: true, retry_after_ms: attesa, in_pausa: inPausa },
      attempts,
      retry_after_ms: attesa,
      sent_to_bridge: !inPausa,
    },
    423,
  );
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
  // Nessun retry per le route dirette (es. GET esplicita).
  const allowFallback = !hasDirectRoute && (tipoOp === "VIDIMAZIONE" || tipoOp === "LOTTO") && candidates.length > 1;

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


  // Permanent operational suspension takes precedence over the timed cooldown.
  // Applies to all Multy aliases, manual calls and scheduled calls, on every PC.
  const issuer = ISSUER_MAP[norm(candidates[0])];
  if ((options.issuerSospesi ?? ISSUER_SOSPESI).includes(issuer)) {
    // La sospensione è un esito operativo previsto, non un guasto HTTP della funzione.
    // Trasporto 200: il client legge lo stato RENTRI 423 nel corpo senza generare
    // FunctionsHttpError, pagine bianche o falsi allarmi di runtime. Nessun inoltro.
    return json({
      success: false, status: 423, mode: "real", error_code: "RENTRI_LOCKED",
      error: "Collegamento RENTRI Multy sospeso su richiesta. Nessun tentativo viene inoltrato; la ripresa richiede autorizzazione esplicita, non avviene dopo 15 minuti.",
      data: { rentri_locked: true, in_pausa: true, sospensione_manuale: true },
      attempts: [], sent_to_bridge: false,
    }, 200);
  }

  /* ── Pausa dopo un blocco del RENTRI: nessuna chiamata esterna ── */
  const pausa = await leggiPausaResidua(fetchImpl, candidates[0]);
  if (pausa > 0) {
    console.warn(`[rentri-vps] RENTRI in pausa dopo un blocco: richiesta non inoltrata, restano ${pausa}ms`);
    return rispostaRentriBloccato(pausa, [], true);
  }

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

      console.log(
        `[rentri-vps] POST ${targetUrl} — cliente=${upstream.cliente}, company=${upstream.company}, ` +
          `issuer=${upstream.issuer}, tipo=${tipoOp}, rentri_path=${route.path}, ` +
          `codice_blocco=${upstream.codice_blocco || "N/A"}, bridge_key=${bridgeKey ? "present" : "missing"}`,
      );

      const doFetch = (signal: AbortSignal) =>
        fetchImpl(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(bridgeKey ? { "x-bridge-key": bridgeKey } : {}),
          },
          body: JSON.stringify(upstream),
          signal,
        });

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        try {
          res = await doFetch(controller.signal);
        } catch (firstErr) {
          const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
          // Il bridge/RENTRI a volte è lento al primo colpo (cold start mTLS): un retry singolo.
          const isAbort = (firstErr instanceof Error && firstErr.name === "AbortError") || /aborted|timeout/i.test(firstMsg);
          if (!isAbort) throw firstErr;
          console.warn("[rentri-vps] retry after connectivity error:", sanitizeMessage(firstMsg, bridgeKey));
          const retryController = new AbortController();
          const retryTimeoutId = setTimeout(() => retryController.abort(), timeoutMs);
          try {
            res = await doFetch(retryController.signal);
          } finally {
            clearTimeout(retryTimeoutId);
          }
        }
      } catch (fetchErr) {
        const rawMessage = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        const message = sanitizeMessage(rawMessage, bridgeKey);
        console.error("[rentri-vps] CONNECTIVITY:", message);
        attempts.push({
          cliente: upstream.cliente, company: upstream.company,
          status: 502, success: false, message, rentri_path: route.path,
        });
        await tracciaOperazione(fetchImpl, {
          cliente: upstream.cliente,
          company: upstream.company,
          registro_id: upstream.registro_id || null,
          tipo_operazione: tipoOp,
          rentri_method: route.method,
          rentri_path: route.path,
          payload_inviato: upstream.payload ?? null,
          http_status: 502,
          success: false,
          error_code: errorCodeForStatus(502),
          error_message: message,
          esito_finale: "DA_ANALIZZARE",
        });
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
            attempts,
          },
          502,
        );
      } finally {
        clearTimeout(timeoutId);
      }

      let text: string;
      try {
        text = await res.text();
      } catch (readErr) {
        const message = sanitizeMessage(readErr instanceof Error ? readErr.message : String(readErr), bridgeKey);
        return json(
          {
            success: false, status: 502, mode: "real",
            error_code: errorCodeForStatus(502),
            error: "Risposta del bridge RENTRI non valida",
            data: { error: message, bridge_invalid_response: true },
            attempts,
          },
          502,
        );
      }

      const data = parseBody(text);
      const msg = extractMsg(data);

      attempts.push({
        cliente: upstream.cliente,
        company: upstream.company,
        status: res.status,
        success: res.ok,
        rentri_path: route.path,
        ...(msg ? { message: msg } : {}),
      });

      lastStatus = res.status;
      lastData = data;
      if (i === 0 && p === 0) { primaryStatus = res.status; primaryData = data; }

      console.log(`[rentri-vps] Risposta bridge: status=${res.status}, cliente=${upstream.cliente}, rentri_path=${route.path}`);

      const transazioneId = extractTransazioneId(data);
      await tracciaOperazione(fetchImpl, {
        cliente: upstream.cliente,
        company: upstream.company,
        registro_id: upstream.registro_id || null,
        tipo_operazione: tipoOp,
        rentri_method: route.method,
        rentri_path: route.path,
        payload_inviato: upstream.payload ?? null,
        risposta: data ?? null,
        transazione_id: transazioneId,
        identificativo_rentri: extractIdentificativoRentri(data),
        http_status: res.status,
        success: res.ok,
        error_code: res.ok ? null : errorCodeForStatus(res.status),
        error_message: res.ok ? null : sanitizeMessage(msg, bridgeKey) || null,
        // 202 Accepted non è un successo finale: resta in verifica finché non si controlla il listato
        esito_finale: !res.ok ? "DA_ANALIZZARE" : res.status === 202 || transazioneId ? "IN_VERIFICA" : "CONFERMATO",
      });

      if (res.ok) {
        return json({ success: true, status: res.status, mode: "real", error_code: null, data, attempts }, res.status);
      }

      // 404: il path alternativo può essere quello corretto sul servizio RENTRI.
      if (res.status === 404 && p < pathsToTry.length - 1) {
        console.warn(`[rentri-vps] 404 su ${route.path} → provo path alternativo`);
        continue;
      }

      if (res.status === 404 && pathsToTry.length > 1) {
        // Tutti i path hanno risposto 404: riporto l'ultimo esito come primario.
        primaryStatus = res.status;
        primaryData = data;
      }

      // Blocco temporaneo del RENTRI (ban WAF, 423 Locked): nessun retry automatico,
      // il chiamante attende retry_after_ms e nel frattempo lavora in locale/cartaceo.
      if (res.status === 423) {
        const attesa = Math.max(PAUSA_BLOCCO_RENTRI_MS, retryAfterMs(res.headers?.get?.("retry-after") ?? null));
        blocchiInMemoria.set(ISSUER_MAP[norm(cur)] ?? norm(cur), Date.now());
        console.warn(`[rentri-vps] 423 RENTRI bloccato: pausa di ${attesa}ms per tutte le richieste`);
        return rispostaRentriBloccato(attesa, attempts, false);
      }

      if (res.status !== 500 || !allowFallback || i === candidates.length - 1) break outer;
      console.warn(`[rentri-vps] fallback → prossimo candidato dopo 500: ${upstream.cliente}`);
      continue outer;
    }

  }

  // Errore 4xx/5xx del bridge: stesso status HTTP verso il chiamante.
  const outStatus = primaryStatus >= 400 && primaryStatus <= 599 ? primaryStatus : 502;
  return json(
    {
      success: false,
      status: primaryStatus,
      mode: "real",
      error_code: errorCodeForStatus(primaryStatus),
      error: sanitizeMessage(
        extractMsg(primaryData) || `Il bridge RENTRI ha risposto con errore HTTP ${primaryStatus}`,
        bridgeKey,
      ),
      data: primaryData,
      attempts,
      fallback_last_status: lastStatus,
      fallback_last_data: lastData,
    },

    outStatus,
  );
}
