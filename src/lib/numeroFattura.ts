/**
 * Numerazione fatture Multyproget: progressivo con sezionale «/P», lo stesso usato su
 * Sibill e nel vecchio gestionale (es. 001077/26 → 1077/P). Richiesta ufficio 14/12/2026.
 * Nel database `numero` resta il progressivo intero; `numero_completo` (numero/anno) è
 * una colonna calcolata usata solo come chiave interna.
 */
export const SEZIONALE_FATTURE = "P";

export function numeroFatturaVisuale(f: { numero?: number | string | null; numero_completo?: string | null } | null | undefined): string {
  if (!f) return "";
  const n = Number(f.numero);
  if (Number.isFinite(n) && n > 0) return `${n}/${SEZIONALE_FATTURE}`;
  return String(f.numero_completo ?? "");
}

/** Progressivo da un numero Sibill come «1075/P» (null se non è della serie /P). */
export function progressivoDaNumeroSibill(numero: unknown): number | null {
  const m = String(numero ?? "").trim().match(/^(\d+)\s*\/\s*P$/i);
  return m ? Number(m[1]) : null;
}
