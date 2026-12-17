/**
 * Promemoria «FIR in bozza da più di 2 ore».
 *
 * Il 17/12/2026 il vecchio controllo (una lettura e una scrittura per OGNI bozza,
 * ripetuto da ogni campanella a ogni rinnovo della sessione) ha prodotto circa
 * 40 richieste al secondo da un solo PC con 963 bozze: le pagine non si caricavano
 * più. Qui il controllo è limitato: poche bozze recenti, due letture e una sola
 * scrittura, al massimo una volta ogni 30 minuti per utente e per scheda.
 */
import { supabase } from "@/lib/supabaseClient";

export const MAX_PROMEMORIA_BOZZE = 20;
export const GIORNI_PROMEMORIA_BOZZE = 7;
export const PAUSA_PROMEMORIA_MS = 30 * 60 * 1000;
const DUE_ORE_MS = 2 * 60 * 60 * 1000;

export interface BozzaPerPromemoria {
  id: string;
  numero_fir: string | null;
  created_at: string;
  tenant_id: string | null;
  /** Numero ufficiale RENTRI: se presente il formulario non è più una bozza. */
  rentri?: string | null;
}

/** Bozze per cui creare un promemoria: mai registrate sul RENTRI, non ancora avvisate, con tetto. */
export function bozzeDaNotificare(
  bozze: BozzaPerPromemoria[],
  giaAvvisate: Set<string>,
  max = MAX_PROMEMORIA_BOZZE,
): BozzaPerPromemoria[] {
  const viste = new Set<string>();
  const esito: BozzaPerPromemoria[] = [];
  for (const b of bozze) {
    if (esito.length >= max) break;
    if (!b?.id || viste.has(b.id)) continue;
    viste.add(b.id);
    if (String(b.rentri ?? "").trim()) continue;
    if (giaAvvisate.has(b.id)) continue;
    esito.push(b);
  }
  return esito;
}

/** True se il controllo può partire ora; in tal caso segna subito l'orario. */
export function prenotaControlloPromemoria(
  userId: string,
  adesso = Date.now(),
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof sessionStorage === "undefined" ? null : sessionStorage,
): boolean {
  const chiave = `promemoria-bozze-fir:${userId}`;
  const ultimo = ultimiControlli.get(chiave) ?? leggi(storage, chiave);
  if (ultimo && adesso - ultimo < PAUSA_PROMEMORIA_MS) return false;
  ultimiControlli.set(chiave, adesso);
  try {
    storage?.setItem(chiave, String(adesso));
  } catch {
    /* storage non disponibile: resta il blocco in memoria */
  }
  return true;
}

const ultimiControlli = new Map<string, number>();

function leggi(storage: Pick<Storage, "getItem"> | null, chiave: string): number {
  try {
    return Number(storage?.getItem(chiave) ?? 0) || 0;
  } catch {
    return 0;
  }
}

/** Solo per i test. */
export function azzeraControlliPromemoria() {
  ultimiControlli.clear();
}

export async function creaPromemoriaBozzeFir(userId: string): Promise<number> {
  if (!userId || !prenotaControlloPromemoria(userId)) return 0;
  const adesso = Date.now();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: bozze, error } = await (supabase as any)
    .from("fir_forms")
    .select("id, numero_fir, created_at, tenant_id, rentri:form_data->>rentri_fir_id")
    .eq("user_id", userId)
    .eq("status", "bozza")
    .lt("created_at", new Date(adesso - DUE_ORE_MS).toISOString())
    .gt("created_at", new Date(adesso - GIORNI_PROMEMORIA_BOZZE * 86_400_000).toISOString())
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(MAX_PROMEMORIA_BOZZE * 3);
  if (error || !bozze?.length) return 0;

  const candidate = bozzeDaNotificare(bozze as unknown as BozzaPerPromemoria[], new Set(), MAX_PROMEMORIA_BOZZE * 3);
  if (!candidate.length) return 0;

  // Una sola lettura (a pagine, con tetto) dei promemoria ancora da leggere.
  const giaAvvisate = new Set<string>();
  const ids = candidate.map((b) => b.id);
  for (let da = 0; da < 5000; ) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: righe, error: errLettura } = await (supabase as any)
      .from("notifications")
      .select("id, reference_id")
      .eq("user_id", userId)
      .eq("type", "fir_draft")
      .eq("is_read", false)
      .in("reference_id", ids)
      .order("id", { ascending: true })
      .range(da, da + 999);
    // Se la lettura fallisce non si scrive nulla: meglio un promemoria in meno che doppioni.
    if (errLettura) return 0;
    if (!righe?.length) break;
    for (const r of righe as { reference_id: string | null }[]) if (r.reference_id) giaAvvisate.add(r.reference_id);
    da += righe.length;
  }

  const nuove = bozzeDaNotificare(candidate, giaAvvisate);
  if (!nuove.length) return 0;
  const { error: errScrittura } = await supabase.from("notifications").insert(
    nuove.map((b) => ({
      user_id: userId,
      type: "fir_draft",
      title: "FIR in bozza",
      body: `Hai un FIR (#${b.numero_fir || "senza numero"}) ancora in bozza da più di 2 ore.`,
      reference_id: b.id,
      reference_type: "fir_form",
      app_context: "transporter",
      tenant_id: b.tenant_id || null,
    })),
  );
  return errScrittura ? 0 : nuove.length;
}
