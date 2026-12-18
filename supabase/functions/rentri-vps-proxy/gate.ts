/**
 * Client of the database gate (scripts/sql/rentri-gate.sql).
 * Every physical attempt towards the RENTRI bridge asks the database first:
 * the decision is atomic across workers, browsers and scheduled jobs.
 * Any gate error means "not sent" (fail closed).
 */

export type RpcGate = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

export interface EntraParams {
  issuer: string;
  metodo: "GET" | "POST";
  chiave: string;
  path: string;
  semantica?: string | null;
  tipo?: string | null;
  priorita: number;
  leaseMs: number;
  attesaMaxMs: number;
  fresco: boolean;
}

export interface EsceParams {
  lease: string;
  issuer: string;
  metodo: "GET" | "POST";
  chiave: string;
  esito: "risposta" | "non_inviata" | "incerta";
  httpStatus?: number | null;
  risposta?: unknown;
  ttlMs?: number;
  retryAfterMs?: number | null;
  motivo?: string | null;
}

export interface EsitoEntrata {
  esito: string;
  lease?: string;
  attendi_ms?: number;
  sonda?: boolean;
  riprova_tra_ms?: number;
  http_status?: number;
  risposta?: unknown;
  letto_il?: string;
  completata_il?: string;
  fingerprint?: string;
  origine?: string;
  motivo?: string | null;
  dal?: string;
  stesso_payload?: boolean;
  dettaglio?: string;
}

export interface RentriGate {
  entra(p: EntraParams): Promise<EsitoEntrata>;
  esce(p: EsceParams): Promise<boolean>;
}

export function creaGate(rpc: RpcGate, dormi: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): RentriGate {
  return {
    async entra(p) {
      try {
        const out = await rpc("rentri_gate_entra", {
          p_issuer: p.issuer, p_metodo: p.metodo, p_chiave: p.chiave, p_path: p.path,
          p_semantica: p.semantica ?? null, p_tipo: p.tipo ?? null, p_priorita: p.priorita,
          p_lease_ms: p.leaseMs, p_attesa_max_ms: p.attesaMaxMs, p_fresco: p.fresco,
        });
        if (!out || typeof out !== "object" || typeof (out as EsitoEntrata).esito !== "string") {
          return { esito: "errore_gate", dettaglio: "risposta del gate non valida" };
        }
        return out as EsitoEntrata;
      } catch (err) {
        return { esito: "errore_gate", dettaglio: err instanceof Error ? err.message : String(err) };
      }
    },
    async esce(p) {
      // The outcome (above all a 423/429) must reach the database: a few bounded retries, database only.
      for (let tentativo = 0; tentativo < 3; tentativo++) {
        try {
          const out = await rpc("rentri_gate_esce", {
            p_lease: p.lease, p_issuer: p.issuer, p_metodo: p.metodo, p_chiave: p.chiave, p_esito: p.esito,
            p_http_status: p.httpStatus ?? null, p_risposta: p.risposta ?? null, p_ttl_ms: Math.round(p.ttlMs ?? 0),
            p_retry_after_ms: p.retryAfterMs == null ? null : Math.round(p.retryAfterMs), p_motivo: p.motivo ?? null,
          });
          if (!out || typeof out !== "object" || (out as { esito?: string }).esito !== "ok") {
            throw new Error("uscita del gate non confermata");
          }
          return true;
        } catch (err) {
          console.error("[rentri-gate] uscita non registrata:", err instanceof Error ? err.message : String(err));
          await dormi(200 * (tentativo + 1));
        }
      }
      return false;
    },
  };
}

/** Gate over PostgREST with the service key. Without configuration it refuses everything. */
export function creaGateRest(fetchImpl: typeof fetch, url?: string, serviceKey?: string): RentriGate {
  return creaGate(async (fn, args) => {
    if (!url || !serviceKey) throw new Error("gate non configurato");
    const res = await fetchImpl(`${url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`gate HTTP ${res.status}`);
    return text ? JSON.parse(text) : null;
  });
}

/** Same route, same key: query parameters sorted, nothing else touched. The bridge still receives the original path. */
export function canonicalizzaPath(path: string): string {
  const raw = String(path ?? "").trim();
  const q = raw.indexOf("?");
  if (q < 0) return raw;
  const base = raw.slice(0, q);
  const coppie = raw.slice(q + 1).split("&").filter(Boolean).map((p) => {
    const i = p.indexOf("=");
    const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };
    return i < 0 ? [dec(p), ""] as const : [dec(p.slice(0, i)), dec(p.slice(i + 1))] as const;
  });
  coppie.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  if (coppie.length === 0) return base;
  return `${base}?${coppie.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function senzaQuery(path: string): string {
  const q = path.indexOf("?");
  return q < 0 ? path : path.slice(0, q);
}

function numeroFirDaPayload(payload: unknown): string {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const p = payload as Record<string, unknown>;
  const partenza = p.dati_partenza as Record<string, unknown> | undefined;
  return String(p.numero_fir ?? partenza?.numero_fir ?? "").replace(/\s+/g, "").toUpperCase();
}

/**
 * Semantic key of an official operation: the same FIR step, whatever the payload.
 * Used only against concurrent sends and unverified outcomes; a corrected payload after a
 * definitive answer is a distinct, allowed operation. Register batches and number requests
 * have no semantic key: only an identical payload is a duplicate.
 */
export function chiaveSemantica(issuer: string, path: string, payload: unknown): string | null {
  const base = senzaQuery(path).replace(/\/+$/, "");
  const m = /^\/formulari\/v1\.0\/([^/]+)(\/.*)?$/.exec(base);
  if (m) return `${issuer}|POST|${base.toUpperCase()}`;
  if (base === "/formulari/v1.0") {
    const numero = numeroFirDaPayload(payload);
    return numero ? `${issuer}|POST|/FORMULARI/V1.0|${numero}` : null;
  }
  return null;
}

/** How long an identical successful POST is answered with its preserved receipt instead of being sent again. */
export function finestraDuplicatoMs(path: string, status: number): number {
  const base = senzaQuery(path);
  // Asking for new FIR numbers twice is legitimate: only a double click is a duplicate.
  if (base.startsWith("/vidimazione-formulari/")) return 30_000;
  const ufficiale = base === "/formulari/v1.0" || /\/(trasporto|accettazione|movimenti)$/.test(base);
  if (!ufficiale) return 60_000;
  // 202 is only technical acceptance: the asynchronous outcome may still be a refusal to correct and resend.
  return status === 202 ? 10 * 60_000 : 24 * 60 * 60_000;
}

function dataFinale(path: string): string | null {
  const m = /[?&](?:data_emissione_a|dataEmissioneA|dataRegistrazioneA|data_registrazione_a)=(\d{4}-\d{2}-\d{2})/.exec(path);
  return m ? m[1] : null;
}

/** Shared read cache duration: short for state, longer for history and immutable documents. */
export function ttlLetturaMs(path: string, adesso: Date = new Date()): number {
  const base = senzaQuery(path);
  if (/\/transazion[ei]\b/.test(base)) return 5_000;
  if (base.startsWith("/vidimazione-formulari/")) {
    if (/\/pdf$/.test(base)) return 6 * 60 * 60_000;
    if (/^\/vidimazione-formulari\/v1\.0\/[^/]+\/[^/]+$/.test(base)) return 60 * 60_000;
    return 3_000;
  }
  const elenco = base === "/formulari/v1.0" || /\/movimenti$/.test(base);
  if (elenco) {
    const fine = dataFinale(path);
    if (fine) {
      const giorni = (adesso.getTime() - Date.parse(`${fine}T23:59:59Z`)) / 86_400_000;
      if (giorni > 14) return 3 * 60 * 60_000;
      if (giorni > 3) return 30 * 60_000;
    }
    return 60_000;
  }
  if (base.startsWith("/formulari/v1.0/")) return /\/pdf$/.test(base) ? 60_000 : 15_000;
  return 30_000;
}

/** Retry-After as seconds or HTTP date; null when absent or unreadable. */
export function retryAfterDaHeader(value: string | null | undefined, adessoMs: number = Date.now()): number | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.round(Number(raw) * 1000);
  const quando = Date.parse(raw);
  if (!Number.isFinite(quando)) return null;
  return Math.max(0, quando - adessoMs);
}
