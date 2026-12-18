/**
 * Bozze mai arrivate al RENTRI che si possono usare come formulario cartaceo.
 *
 * Un numero è proposto solo se NON risulta da nessuna parte come già usato:
 * né in un altro formulario inviato/chiuso/cartaceo, né nei movimenti, né nel
 * registro, né negli invii confermati, né in una lettura riuscita del RENTRI.
 * In più deve essere un numero che il programma ha ricevuto dalla vidimazione
 * (serbatoio numeri) e che non è stato consumato. Solo letture.
 */
import { supabase } from "@/lib/supabaseClient";
import { TENANT_RENTRI } from "@/lib/rentriBlockCodes";

export const normNumeroFir = (v?: string | null) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const NUMERO_VALIDO = /^([A-Z]{5})(\d{6})([A-Z]{2})$/;

export interface BozzaCandidata {
  id: string;
  numero_fir: string | null;
  created_at: string;
  status?: string | null;
  deleted_by_user?: boolean | null;
  rentri_fir_id?: unknown;
  formato?: string | null;
  produttore_denominazione?: string | null;
  destinatario_denominazione?: string | null;
  codice_eer?: string | null;
  quantita?: number | null;
}

export interface BozzaUsabile extends BozzaCandidata {
  numero: string; // normalizzato, senza spazi
  compilata: boolean;
}

const haRentri = (v: unknown) => (typeof v === "string" ? v.trim().length > 0 : Boolean(v));

/** Filtro locale: bozza vera, mai inviata, non già cartacea, numero dei blocchi della società. */
export function bozzeMaiInviate(bozze: BozzaCandidata[], blocchi: string[]): BozzaUsabile[] {
  const ammessi = new Set(blocchi.map((b) => b.toUpperCase()));
  const out: BozzaUsabile[] = [];
  for (const b of bozze) {
    if (String(b.status ?? "bozza").toLowerCase() !== "bozza") continue;
    if (b.deleted_by_user) continue;
    if (haRentri(b.rentri_fir_id)) continue;
    if (String(b.formato ?? "").toLowerCase() === "cartaceo") continue;
    const numero = normNumeroFir(b.numero_fir);
    const m = numero.match(NUMERO_VALIDO);
    if (!m || !ammessi.has(m[1])) continue;
    out.push({
      ...b,
      numero,
      compilata: Boolean((b.produttore_denominazione || "").trim() || (b.codice_eer || "").trim() || (b.destinatario_denominazione || "").trim()),
    });
  }
  return out;
}

/**
 * Selezione finale: esclude i numeri già impegnati o non presenti nel serbatoio,
 * tiene una sola bozza per numero (la più vecchia) e ordina dalla più vecchia.
 */
export function selezionaBozzeUsabili(
  candidate: BozzaUsabile[],
  numeriImpegnati: Set<string>,
  statoSerbatoio: Map<string, string>,
): BozzaUsabile[] {
  const ordinate = [...candidate].sort(
    (a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.numero.localeCompare(b.numero),
  );
  const visti = new Set<string>();
  const out: BozzaUsabile[] = [];
  for (const b of ordinate) {
    if (visti.has(b.numero)) continue;
    visti.add(b.numero);
    if (numeriImpegnati.has(b.numero)) continue;
    const stato = statoSerbatoio.get(b.numero);
    if (!stato || stato === "consumed") continue;
    out.push(b);
  }
  return out;
}

export function blocchiDiTenant(mnContext: "multyproget" | "niyol"): string[] {
  const cfg = TENANT_RENTRI[mnContext === "niyol" ? "niyol" : "multy"];
  return cfg.blocks.map((b) => b.code);
}

const SELECT_BOZZA =
  "id, numero_fir, created_at, status, deleted_by_user, produttore_denominazione, destinatario_denominazione, codice_eer, quantita, rentri_fir_id:form_data->>rentri_fir_id, formato:form_data->>formato_fir";

/** Tutte le scritture possibili dello stesso numero nelle tabelle (con/senza spazi, maiuscolo/minuscolo). */
function varianti(numero: string): string[] {
  const m = numero.match(NUMERO_VALIDO);
  if (!m) return [numero];
  const spaziato = `${m[1]} ${m[2]} ${m[3]}`;
  return [numero, spaziato, numero.toLowerCase(), spaziato.toLowerCase()];
}

function aBlocchi<T>(lista: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

/** Legge le bozze usabili come cartaceo, dalla più vecchia. Qualsiasi controllo fallito blocca l'elenco. */
export async function caricaBozzeUsabiliCartaceo(
  tenantId: string,
  mnContext: "multyproget" | "niyol",
): Promise<BozzaUsabile[]> {
  const righe: BozzaCandidata[] = [];
  for (let da = 0; ; ) {
    const { data, error } = await (supabase as any)
      .from("fir_forms")
      .select(SELECT_BOZZA)
      .eq("tenant_id", tenantId)
      .eq("status", "bozza")
      .eq("deleted_by_user", false)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(da, da + 999);
    if (error) throw error;
    const pagina = (data ?? []) as BozzaCandidata[];
    if (pagina.length === 0) break;
    righe.push(...pagina);
    da += pagina.length;
  }

  const candidate = bozzeMaiInviate(righe, blocchiDiTenant(mnContext));
  if (candidate.length === 0) return [];
  const numeri = Array.from(new Set(candidate.map((c) => c.numero)));
  const impegnati = new Set<string>();
  const serbatoio = new Map<string, string>();

  for (const gruppo of aBlocchi(numeri, 40)) {
    const scritture = gruppo.flatMap(varianti);
    const [altri, mov, reg, esiti, pool] = await Promise.all([
      (supabase as any).from("fir_forms").select("id, numero_fir, status, rentri_fir_id:form_data->>rentri_fir_id, formato:form_data->>formato_fir").in("numero_fir", scritture),
      supabase.from("movimenti_impianto").select("numero_fir").in("numero_fir", scritture),
      (supabase as any).from("registro_generale").select("numero_formulario").in("numero_formulario", scritture),
      (supabase as any).from("rentri_registro_esiti").select("numero_fir").in("numero_fir", scritture),
      supabase.from("fir_number_pool").select("fir_number, status").in("fir_number", scritture),
    ]);
    for (const r of [altri, mov, reg, esiti, pool]) if (r.error) throw r.error;

    for (const f of (altri.data ?? []) as any[]) {
      const usato =
        String(f.status ?? "").toLowerCase() !== "bozza" ||
        haRentri(f.rentri_fir_id) ||
        String(f.formato ?? "").toLowerCase() === "cartaceo";
      if (usato) impegnati.add(normNumeroFir(f.numero_fir));
    }
    for (const m of (mov.data ?? []) as any[]) impegnati.add(normNumeroFir(m.numero_fir));
    for (const m of (reg.data ?? []) as any[]) impegnati.add(normNumeroFir(m.numero_formulario));
    for (const m of (esiti.data ?? []) as any[]) impegnati.add(normNumeroFir(m.numero_fir));
    for (const p of (pool.data ?? []) as any[]) serbatoio.set(normNumeroFir(p.fir_number), String(p.status ?? ""));
  }

  // Letture riuscite del RENTRI che citano il numero: il formulario esiste già sul RENTRI.
  for (const gruppo of aBlocchi(numeri, 15)) {
    const filtro = gruppo
      .map((n) => {
        const m = n.match(NUMERO_VALIDO)!;
        return `rentri_path.ilike.*${m[1]}*${m[2]}*${m[3]}*`;
      })
      .join(",");
    const { data, error } = await (supabase as any)
      .from("rentri_operazioni")
      .select("rentri_path")
      .gte("http_status", 200)
      .lt("http_status", 300)
      .or(filtro)
      .limit(1000);
    if (error) throw error;
    for (const r of (data ?? []) as any[]) {
      const testo = normNumeroFir(decodeURIComponentSicuro(String(r.rentri_path ?? "")));
      for (const n of gruppo) if (testo.includes(n)) impegnati.add(n);
    }
  }

  return selezionaBozzeUsabili(candidate, impegnati, serbatoio);
}

function decodeURIComponentSicuro(v: string): string {
  try { return decodeURIComponent(v); } catch { return v; }
}
