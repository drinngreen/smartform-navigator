/**
 * Doppioni nell'archivio ditte: la stessa ditta scritta in modi diversi («RIVA SRL», «RIVA S.R.L.») o salvata più
 * volte con schede più o meno complete. Qui si riconoscono e si sceglie la scheda da tenere; l'unione vera la fa il
 * database (unisci_anagrafiche_mp) e solo dopo la conferma di chi lavora.
 */
export interface Ditta { id: string; ragione_sociale: string; partita_iva?: string | null; codice_fiscale?: string | null; indirizzo?: string | null; citta?: string | null; provincia?: string | null; cap?: string | null; email?: string | null; pec?: string | null; telefono?: string | null; codice_destinatario?: string | null; created_at?: string | null; attivo?: boolean | null }

const FORME = /\b(s\s*\.?\s*r\s*\.?\s*l\s*\.?\s*s?|s\s*\.?\s*u\s*\.?\s*r\s*\.?\s*l|s\s*\.?\s*p\s*\.?\s*a|s\s*\.?\s*n\s*\.?\s*c|s\s*\.?\s*a\s*\.?\s*s|societa|soc|cooperativa|coop|ditta|impresa|unipersonale|semplificata|di|e|d\s*\.?\s*o\s*\.?\s*o)\b\.?/g;
/** The name without legal form, accents, punctuation and spaces: «D.B.S. Rottami S.r.l.» → «dbsrottami». */
export function chiaveNome(nome: string): string {
  return nome.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/&/g, " ").replace(FORME, " ").replace(/[^a-z0-9]/g, "");
}
export const chiaveFiscale = (d: Ditta) => (d.partita_iva || d.codice_fiscale || "").replace(/\s+/g, "").replace(/^IT/i, "").toUpperCase();

const CAMPI: (keyof Ditta)[] = ["ragione_sociale", "partita_iva", "indirizzo", "citta", "provincia", "cap", "email", "pec", "telefono", "codice_destinatario"];
/** How complete a card is, 0–100: the fields an office needs to write a form or an invoice. */
export function completezza(d: Ditta): number {
  const pieni = CAMPI.filter((k) => String(d[k] ?? "").trim()).length + (String(d.partita_iva || d.codice_fiscale || "").trim() ? 0 : 0);
  return Math.round((pieni / CAMPI.length) * 100);
}
export type Gruppo = { chiave: string; motivo: "stessa P.IVA / C.F." | "stesso nome"; ditte: Ditta[]; tenere: string };
/** Groups of probable duplicates. Same VAT/tax code = same company; same name only when no different VAT code says otherwise. */
export function trovaDoppioni(ditte: Ditta[]): Gruppo[] {
  const attive = ditte.filter((d) => d.attivo !== false && d.ragione_sociale?.trim());
  const out: Gruppo[] = []; const usate = new Set<string>();
  const per = new Map<string, Ditta[]>();
  for (const d of attive) { const f = chiaveFiscale(d); if (f.length >= 8) per.set(`f:${f}`, [...(per.get(`f:${f}`) ?? []), d]); }
  for (const [k, g] of per) if (g.length > 1) { out.push(gruppo(k, "stessa P.IVA / C.F.", g)); g.forEach((d) => usate.add(d.id)); }
  const nomi = new Map<string, Ditta[]>();
  for (const d of attive) { if (usate.has(d.id)) continue; const n = chiaveNome(d.ragione_sociale); if (n.length >= 3) nomi.set(n, [...(nomi.get(n) ?? []), d]); }
  for (const [k, g] of nomi) {
    if (g.length < 2) continue;
    const fiscali = new Set(g.map(chiaveFiscale).filter((x) => x.length >= 8));
    if (fiscali.size > 1) continue; // same name, different VAT numbers: different companies
    out.push(gruppo(`n:${k}`, "stesso nome", g));
  }
  return out.sort((a, b) => b.ditte.length - a.ditte.length || a.ditte[0]!.ragione_sociale.localeCompare(b.ditte[0]!.ragione_sociale));
}
function gruppo(chiave: string, motivo: Gruppo["motivo"], ditte: Ditta[]): Gruppo {
  const ord = [...ditte].sort((a, b) => completezza(b) - completezza(a) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
  return { chiave, motivo, ditte: ord, tenere: ord[0]!.id };
}
/** Before saving a new company: the cards that are probably the same one. */
export function giaPresenti(nuova: Ditta, ditte: Ditta[]): Ditta[] {
  const f = chiaveFiscale(nuova), n = chiaveNome(nuova.ragione_sociale || "");
  return ditte.filter((d) => d.attivo !== false && d.id !== nuova.id && ((f.length >= 8 && chiaveFiscale(d) === f) || (n.length >= 3 && chiaveNome(d.ragione_sociale) === n && !(f.length >= 8 && chiaveFiscale(d).length >= 8 && chiaveFiscale(d) !== f))));
}
