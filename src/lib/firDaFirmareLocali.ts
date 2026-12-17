import { normalizzaNumeroFir } from "@/lib/firProduttoreGiacenza";

/** Riga di fir_forms letta per l'elenco «FIR da firmare» (sola lettura). */
export interface FormularioSalvato {
  id: string;
  numero_fir: string | null;
  status: string | null;
  tenant_id: string;
  codice_eer?: string | null;
  quantita?: number | string | null;
  unita_misura?: string | null;
  data_partenza?: string | null;
  updated_at: string;
  produttore_denominazione?: string | null;
  produttore_codice_fiscale?: string | null;
  produttore_indirizzo?: string | null;
  trasportatore_denominazione?: string | null;
  trasportatore_codice_fiscale?: string | null;
  destinatario_denominazione?: string | null;
  destinatario_codice_fiscale?: string | null;
  rentri_fir_id?: string | null;
}

/**
 * Formulari registrati sul RENTRI dal programma (hanno il numero ufficiale) che la
 * lettura dal RENTRI non ha restituito: vanno comunque mostrati in «FIR da firmare».
 * Una bozza senza numero RENTRI non è mai inclusa; un FIR già letto dal RENTRI non è duplicato.
 */
export function righeLocaliMancanti(salvati: FormularioSalvato[], lettiDalRentri: Set<string>): FormularioSalvato[] {
  const visti = new Set<string>();
  const out: FormularioSalvato[] = [];
  for (const f of salvati) {
    if (!String(f.rentri_fir_id ?? "").trim()) continue;
    const numero = normalizzaNumeroFir(f.numero_fir || f.rentri_fir_id);
    if (!numero || lettiDalRentri.has(numero) || visti.has(numero)) continue;
    visti.add(numero);
    out.push(f);
  }
  return out;
}
