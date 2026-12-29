/**
 * Cartacei veloci: un numero vidimato sul momento (o già nel serbatoio) diventa subito
 * un formulario cartaceo da compilare, con il QR ufficiale letto dal RENTRI.
 * Il numero vidimato viene sempre salvato nel serbatoio PRIMA di creare il formulario:
 * se un passaggio successivo fallisce il numero non va perso.
 */
import { supabase } from "@/lib/supabaseClient";
import { TENANT_RENTRI, type BlockCode } from "@/lib/rentriBlockCodes";
import { vidimaFIRAsync, type RentriCliente } from "@/lib/rentriVpsApi";
import { resolveFirQrDataUrl } from "@/lib/firPrintDecorations";

export const SERBATOIO_CONDIVISO = "00000000-0000-0000-0000-000000000000";
export type ContestoCartaceo = "multyproget" | "niyol";

export interface CartaceoVeloce {
  draftId: string;
  numero: string;
  /** Immagine del QR ufficiale; null se il RENTRI non lo ha restituito. */
  qr: string | null;
}

/** Il numero è vidimato e salvato nel serbatoio, ma il formulario non si è aperto. */
export class NumeroVidimatoNonAperto extends Error {
  constructor(public numero: string, causa: string) {
    super(`Il numero ${numero} è stato vidimato ed è nel serbatoio, ma il formulario non si è aperto (${causa}). Riprendilo da «Numero già vidimato»: non serve vidimarne un altro.`);
    this.name = "NumeroVidimatoNonAperto";
  }
}

const chiaveSocieta = (c: ContestoCartaceo): "multy" | "niyol" => (c === "niyol" ? "niyol" : "multy");

export function blocchiCartaceoVeloce(mnContext: ContestoCartaceo): BlockCode[] {
  return TENANT_RENTRI[chiaveSocieta(mnContext)].blocks;
}

/** Numeri vidimati ancora liberi nel serbatoio della società, dal più vecchio. Sola lettura. */
export async function numeriVidimatiLiberi(mnContext: ContestoCartaceo): Promise<string[]> {
  const blocchi = new Set(blocchiCartaceoVeloce(mnContext).map((b) => b.code));
  const { data, error } = await supabase
    .from("fir_number_pool")
    .select("fir_number, created_at")
    .eq("societa_id", chiaveSocieta(mnContext))
    .eq("status", "available")
    .eq("user_id", SERBATOIO_CONDIVISO)
    .eq("suspended", false)
    .order("created_at", { ascending: true })
    .order("fir_number", { ascending: true })
    .limit(200);
  if (error) throw error;
  return ((data ?? []) as { fir_number: string }[])
    .map((r) => String(r.fir_number ?? "").trim().toUpperCase())
    .filter((n) => blocchi.has(n.slice(0, 5)));
}

/** Crea (o riapre) il formulario cartaceo di un numero già vidimato e ne legge il QR ufficiale. */
export async function apriCartaceoDaNumero(p: {
  numero: string;
  tenantId: string;
  mnContext: ContestoCartaceo;
}): Promise<CartaceoVeloce> {
  const { data: auth } = await supabase.auth.getUser();
  const userId = auth?.user?.id;
  if (!userId) throw new Error("Sessione scaduta: accedi di nuovo");

  const { data: draftId, error } = await supabase.rpc("create_manual_fir_draft_for_tenant" as never, {
    p_user_id: userId,
    p_tenant_id: p.tenantId,
    p_numero_fir: p.numero,
  } as never);
  if (error) throw new Error(error.message);
  if (!draftId) throw new Error("formulario non creato");
  const id = String(draftId);

  const { data: riga, error: errLettura } = await supabase
    .from("fir_forms").select("status, form_data").eq("id", id).maybeSingle();
  if (errLettura) throw new Error(errLettura.message);
  const dati = (((riga as any)?.form_data ?? {}) as Record<string, any>);
  if (String((riga as any)?.status ?? "bozza") !== "bozza" || dati.rentri_fir_id) {
    throw new Error("questo numero è già stato usato per un formulario inviato");
  }
  if (dati.formato_fir !== "cartaceo") {
    const { error: errFormato } = await supabase
      .from("fir_forms").update({ form_data: { ...dati, formato_fir: "cartaceo" } } as never).eq("id", id);
    if (errFormato) throw new Error(errFormato.message);
  }

  // Mai un QR locale: solo quello firmato dal RENTRI. Se manca, il formulario resta compilabile.
  const qr = await resolveFirQrDataUrl(p.numero, chiaveSocieta(p.mnContext));
  return { draftId: id, numero: p.numero, qr };
}

/** Vidima UN numero sul momento, lo salva nel serbatoio e apre il suo formulario cartaceo. */
export async function vidimaEApriCartaceo(p: {
  tenantId: string;
  mnContext: ContestoCartaceo;
  blocco: string;
  onProgress?: (msg: string) => void;
}): Promise<CartaceoVeloce> {
  const societa = chiaveSocieta(p.mnContext);
  const blocco = blocchiCartaceoVeloce(p.mnContext).find((b) => b.code === p.blocco);
  if (!blocco) throw new Error(`Il blocco ${p.blocco} non appartiene a questa società`);

  const esito = await vidimaFIRAsync(
    societa as RentriCliente, 1, blocco.code,
    blocco.sito ? TENANT_RENTRI[societa].unitId : undefined,
    p.onProgress,
  );
  const numero = (esito.numeri ?? []).find((n) => n && !n.startsWith("TEST-") && !n.startsWith("FIR-"));
  if (!numero) {
    throw new Error(esito.pending
      ? "Il RENTRI ha accettato la richiesta ma il numero non è ancora leggibile: nessun formulario creato. Attendi un minuto e acquisiscilo da Console RENTRI → Numeri FIR prima di vidimarne un altro."
      : "Il RENTRI non ha rilasciato nessun numero: vidimazione non riuscita, nessun formulario creato.");
  }

  const { error: errSerbatoio } = await supabase.from("fir_number_pool").insert({
    fir_number: numero, user_id: SERBATOIO_CONDIVISO, status: "available", societa_id: societa,
  } as never);
  // Il numero esiste comunque sul RENTRI: se il serbatoio non lo registra si prosegue lo stesso.
  if (errSerbatoio) p.onProgress?.("Numero vidimato; registrazione nel serbatoio non riuscita, proseguo con il formulario…");

  p.onProgress?.(`Numero ${numero} vidimato: apro il formulario…`);
  try {
    return await apriCartaceoDaNumero({ numero, tenantId: p.tenantId, mnContext: p.mnContext });
  } catch (e: any) {
    throw new NumeroVidimatoNonAperto(numero, String(e?.message ?? e));
  }
}
