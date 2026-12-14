/**
 * Comuni italiani per gli indirizzi dei formulari: chi carica spesso riceve solo città e via,
 * qui trova provincia e CAP senza cercarli online. L'elenco si carica alla prima ricerca.
 */
export interface Comune { nome: string; sigla: string; provincia: string; cap: string[] }

let cache: Comune[] | null = null;
export function parseComuni(testo: string): Comune[] {
  return testo.split("\n").filter(Boolean).map((r) => { const [nome = "", sigla = "", provincia = "", cap = ""] = r.split("|"); return { nome, sigla, provincia, cap: cap.split(" ").filter(Boolean) }; });
}
export async function comuni(): Promise<Comune[]> {
  if (cache) return cache;
  const { COMUNI_TESTO } = await import("@/data/comuniElenco");
  cache = parseComuni(COMUNI_TESTO);
  return cache;
}
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

/** Comuni che corrispondono a quello che si scrive: prima quelli che iniziano così, poi quelli che lo contengono; un CAP trova il suo comune. */
export function cercaComuni(elenco: Comune[], q: string, sigla = "", max = 8): Comune[] {
  const t = norm(q); const p = sigla.trim().toUpperCase();
  const base = p ? elenco.filter((c) => c.sigla === p) : elenco;
  if (!t) return p ? base.slice(0, max) : [];
  if (/^\d{3,5}$/.test(t)) return base.filter((c) => c.cap.some((x) => x.startsWith(t))).slice(0, max);
  const inizio: Comune[] = [], dentro: Comune[] = [];
  for (const c of base) { const n = norm(c.nome); if (n.startsWith(t)) inizio.push(c); else if (n.includes(t)) dentro.push(c); if (inizio.length >= max) break; }
  return [...inizio, ...dentro].slice(0, max);
}
/** Le province (sigla e nome), in ordine di sigla, per la tendina. */
export function province(elenco: Comune[]): { sigla: string; nome: string }[] {
  const m = new Map<string, string>(); for (const c of elenco) if (!m.has(c.sigla)) m.set(c.sigla, c.provincia);
  return [...m].map(([sigla, nome]) => ({ sigla, nome })).sort((a, b) => a.sigla.localeCompare(b.sigla));
}
/** Il comune esatto scritto (anche con sigla) — per completare provincia e CAP di un indirizzo già salvato. */
export function trovaComune(elenco: Comune[], nome: string, sigla = ""): Comune | null {
  const t = norm(nome); if (!t) return null; const p = sigla.trim().toUpperCase();
  return elenco.find((c) => norm(c.nome) === t && (!p || c.sigla === p)) ?? null;
}

/**
 * Via e civico da un indirizzo scritto a mano, anche con la ragione sociale davanti
 * («Cantiere Rossi - Via Roma 5» → via «Via Roma», civico «5»). Serve per i comuni con più CAP,
 * dove il CAP dipende dalla via (richiesta ufficio 14/12/2026).
 */
const TIPI_VIA = "via|viale|v\\.le|corso|c\\.so|piazza|p\\.zza|p\\.za|piazzale|largo|vicolo|strada|str\\.|stradale|lungo\\w*|borgata|frazione|fraz\\.|localit[aà]|loc\\.|regione|reg\\.|contrada|c\\.da|traversa|salita|via\\s+privata";
export function estraiVia(indirizzo: string): { via: string; civico: string } | null {
  const s = String(indirizzo || "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const m = s.match(new RegExp(`(?:^|[\\s,;\\-–(])((?:${TIPI_VIA})\\s+[^,;()\\d]+)\\s*,?\\s*(\\d+[a-z]?(?:\\s*\\/\\s*\\w+)?)?(?=\\s|[,;()]|$)`, "i"));
  if (!m) return null;
  return { via: m[1].trim(), civico: (m[2] || "").replace(/\s+/g, "") };
}
/** Chiave di confronto per una via: minuscole, senza accenti né punteggiatura, abbreviazioni sciolte. */
export function chiaveVia(via: string): string {
  return norm(String(via || "")
    .replace(/\bv\.le\b/gi, "viale").replace(/\bc\.so\b/gi, "corso").replace(/\bp\.?z{1,2}a\b/gi, "piazza")
    .replace(/\bstr\.\s*/gi, "strada ").replace(/\bloc\.\s*/gi, "localita ").replace(/\bfraz\.\s*/gi, "frazione "));
}
