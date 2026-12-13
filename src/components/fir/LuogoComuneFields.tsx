import { useEffect, useMemo, useRef, useState } from "react";
import { History, MapPin } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";
import { cercaComuni, comuni, province, trovaComune, type Comune } from "@/lib/comuniCerca";

/**
 * Indirizzo di partenza (cantiere / luogo di produzione) senza cercare nulla online:
 * - indirizzi già usati nei formulari (prima quelli di questo produttore) da riprendere con un clic;
 * - provincia da tendina, comune che si completa mentre si scrive (anche dal CAP);
 * - CAP e provincia si compilano da soli scegliendo il comune.
 */
export interface Luogo { indirizzo: string; comune: string; provincia: string; cap: string }
type Usato = Luogo & { volte: number; tuo: boolean };

const lbl = "text-[10px] font-mono uppercase tracking-wider mb-1 block text-white/80";
const inp = "w-full rounded-lg px-3 py-2 text-white text-sm placeholder:text-white/40 bg-secondary/50 border border-border focus:outline-none focus:ring-1 focus:ring-primary/50";

export function LuogoComuneFields({ value, onChange, produttoreCF }: { value: Luogo; onChange: (p: Partial<Luogo>) => void; produttoreCF?: string }) {
  const [elenco, setElenco] = useState<Comune[]>([]);
  const [aperto, setAperto] = useState(false);
  const [usati, setUsati] = useState<Usato[]>([]);
  const [vediUsati, setVediUsati] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { void comuni().then(setElenco); }, []);
  // addresses already used in the forms: this producer's first, then the others (most used first)
  useEffect(() => {
    let off = false;
    (async () => {
      const { data } = await (supabase as any).from("fir_forms")
        .select("cf:produttore_codice_fiscale, i:form_data->>cantiere_indirizzo, c:form_data->>cantiere_comune, p:form_data->>cantiere_provincia, k:form_data->>cantiere_cap")
        .not("form_data->>cantiere_indirizzo", "is", null).neq("form_data->>cantiere_indirizzo", "").order("created_at", { ascending: false }).limit(800);
      const cf = (produttoreCF || "").trim().toUpperCase(); const m = new Map<string, Usato>();
      for (const r of (data || []) as { cf: string | null; i: string; c: string | null; p: string | null; k: string | null }[]) {
        const key = `${r.i}|${r.c}`.toLowerCase().replace(/\s+/g, " ").trim(); const tuo = !!cf && (r.cf || "").toUpperCase() === cf;
        const u = m.get(key); if (u) { u.volte++; u.tuo = u.tuo || tuo; } else m.set(key, { indirizzo: r.i, comune: r.c || "", provincia: r.p || "", cap: r.k || "", volte: 1, tuo });
      }
      if (!off) setUsati([...m.values()].sort((a, b) => Number(b.tuo) - Number(a.tuo) || b.volte - a.volte));
    })().catch(() => undefined);
    return () => { off = true; };
  }, [produttoreCF]);
  useEffect(() => { const f = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) { setAperto(false); setVediUsati(false); } }; document.addEventListener("mousedown", f); return () => document.removeEventListener("mousedown", f); }, []);

  const prov = useMemo(() => province(elenco), [elenco]);
  const trovati = useMemo(() => (aperto ? cercaComuni(elenco, value.comune, value.provincia) : []), [aperto, elenco, value.comune, value.provincia]);
  const scelto = useMemo(() => trovaComune(elenco, value.comune, value.provincia), [elenco, value.comune, value.provincia]);
  const usatiFiltrati = useMemo(() => { const q = value.indirizzo.trim().toLowerCase(); return (q.length >= 2 ? usati.filter((u) => `${u.indirizzo} ${u.comune}`.toLowerCase().includes(q)) : usati).slice(0, 8); }, [usati, value.indirizzo]);

  const scegli = (c: Comune) => { onChange({ comune: c.nome, provincia: c.sigla, cap: c.cap.length === 1 ? c.cap[0]! : c.cap.includes(value.cap) ? value.cap : "" }); setAperto(false); };

  return (
    <div ref={box} className="space-y-3">
      <div className="relative">
        <label className={lbl}>Indirizzo cantiere (con eventuale ragione sociale)</label>
        <input className={inp} value={value.indirizzo} placeholder="es. Cantiere Rossi - Via Roma 5" onFocus={() => setVediUsati(true)} onChange={(e) => { onChange({ indirizzo: e.target.value }); setVediUsati(true); }} />
        {vediUsati && usatiFiltrati.length > 0 && (
          <div className="absolute z-30 mt-1 w-full rounded-lg border border-primary/30 bg-background/95 shadow-xl max-h-64 overflow-auto">
            <p className="px-3 pt-2 text-[10px] uppercase tracking-wider text-white/50 flex items-center gap-1"><History className="h-3 w-3" /> Indirizzi già usati</p>
            {usatiFiltrati.map((u, i) => (
              <button key={i} type="button" className="w-full text-left px-3 py-2 text-sm text-white hover:bg-primary/15" onClick={() => { onChange({ indirizzo: u.indirizzo, comune: u.comune, provincia: u.provincia, cap: u.cap }); setVediUsati(false); }}>
                {u.indirizzo} <span className="text-white/50">· {[u.comune, u.provincia && `(${u.provincia})`, u.cap].filter(Boolean).join(" ")}</span>
                {u.tuo && <span className="ml-2 text-[10px] text-emerald-300">questo produttore</span>}
                {u.volte > 1 && <span className="ml-2 text-[10px] text-white/40">{u.volte} volte</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={lbl}>Provincia</label>
          <select className={inp} value={value.provincia} onChange={(e) => { const s = e.target.value; onChange({ provincia: s, ...(scelto && scelto.sigla !== s ? { comune: "", cap: "" } : {}) }); }}>
            <option value="">— tutte —</option>
            {prov.map((p) => <option key={p.sigla} value={p.sigla}>{p.sigla} · {p.nome}</option>)}
            {value.provincia && !prov.some((p) => p.sigla === value.provincia) && <option value={value.provincia}>{value.provincia}</option>}
          </select>
        </div>
        <div className="relative">
          <label className={lbl}>Comune</label>
          <input className={inp} value={value.comune} placeholder="scrivi il comune o il CAP" onFocus={() => setAperto(true)} onChange={(e) => { onChange({ comune: e.target.value }); setAperto(true); }} autoComplete="off" />
          {aperto && trovati.length > 0 && (
            <div className="absolute z-30 mt-1 w-full rounded-lg border border-primary/30 bg-background/95 shadow-xl max-h-64 overflow-auto">
              {trovati.map((c) => (
                <button key={`${c.nome}|${c.sigla}`} type="button" className="w-full text-left px-3 py-2 text-sm text-white hover:bg-primary/15 flex items-center gap-2" onClick={() => scegli(c)}>
                  <MapPin className="h-3.5 w-3.5 text-primary shrink-0" />{c.nome} <span className="text-white/50">({c.sigla}) · {c.cap.length === 1 ? c.cap[0] : `${c.cap[0]}–${c.cap[c.cap.length - 1]}`}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div>
        <label className={lbl}>CAP</label>
        {scelto && scelto.cap.length > 1 ? (
          <select className={inp} value={value.cap} onChange={(e) => onChange({ cap: e.target.value })}>
            <option value="">— scegli il CAP di {scelto.nome} —</option>
            {scelto.cap.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        ) : (
          <input className={inp} value={value.cap} onChange={(e) => onChange({ cap: e.target.value })} inputMode="numeric" maxLength={5} placeholder="si compila scegliendo il comune" />
        )}
      </div>
    </div>
  );
}
