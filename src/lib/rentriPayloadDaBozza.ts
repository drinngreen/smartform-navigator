import { useMNFIRStore } from "@/stores/mnFirStore";
import { mapStoreToRentriFirPayload } from "@/lib/rentriFirPayloadFromStore";
import { getTenantConfig } from "@/lib/rentriBlockCodes";
import type { RentriCliente } from "@/lib/rentriVpsApi";

/**
 * Payload RENTRI di una bozza salvata, costruito con gli stessi dati e lo stesso
 * convertitore del formulario standard (conducente, targa, data e ora, cantiere,
 * autorizzazioni). Serve agli invii fatti fuori dal formulario aperto (scheda
 * Bozze, coda di reinvio): nessun dato viene ricostruito o inventato.
 */
export async function payloadRentriDaBozza(cliente: RentriCliente, riga: Record<string, any>) {
  // Lo stato del formulario eventualmente aperto altrove non va perso.
  const precedente = useMNFIRStore.getState();
  let dati: Record<string, any>;
  try {
    precedente.loadFromDatabase(riga as any);
    dati = { ...(useMNFIRStore.getState().data as Record<string, any>) };
  } finally {
    useMNFIRStore.setState(precedente, true);
  }
  const cfgTenant = getTenantConfig(String(cliente));
  const cfProduttore = String(dati.produttoreCF || "").replace(/\s/g, "").toUpperCase();
  const firmaComeProduttore = !!cfgTenant?.issuer && cfProduttore === String(cfgTenant.issuer).toUpperCase();
  return mapStoreToRentriFirPayload(cliente, dati, { firmaComeProduttore });
}
