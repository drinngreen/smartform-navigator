import { useEffect, useState } from "react";
import { Truck } from "lucide-react";
import { supabase } from "@/lib/supabaseClient";

interface Props {
  /** Codice fiscale / P.IVA del trasportatore scelto nella sezione 4. */
  trasportatoreCF: string;
  targa: string;
  rimorchio: string;
  onTarga: (targa: string) => void;
  onRimorchio: (rimorchio: string) => void;
}

type Mezzo = { targa: string; tipo: string };

const norm = (v: unknown) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Targhe ufficiali del trasportatore (es. Niyol) come pulsanti: un clic sulla motrice
 * e uno sul rimorchio, senza scrivere la targa (richiesta ufficio 14/12/2026).
 * Legge le targhe salvate in anagrafica per quella ditta (tipo A = motrice, R = rimorchio).
 */
export function TargheTrasportatore({ trasportatoreCF, targa, rimorchio, onTarga, onRimorchio }: Props) {
  const [mezzi, setMezzi] = useState<Mezzo[]>([]);
  const cf = norm(trasportatoreCF);

  useEffect(() => {
    let annullato = false;
    if (!cf) { setMezzi([]); return; }
    (async () => {
      const { data: ditte } = await (supabase as any)
        .from("anagrafica_aziende_mp")
        .select("id,codice_fiscale,partita_iva")
        .or(`codice_fiscale.eq.${cf},partita_iva.eq.${cf}`)
        .limit(20);
      const ids = (ditte || []).map((d: any) => d.id);
      if (!ids.length) { if (!annullato) setMezzi([]); return; }
      const { data: targhe } = await (supabase as any)
        .from("cliente_targhe")
        .select("targa,tipo_mezzo")
        .in("cliente_id", ids)
        .limit(100);
      const visti = new Map<string, Mezzo>();
      for (const t of targhe || []) {
        const k = norm(t.targa);
        if (k && !visti.has(k)) visti.set(k, { targa: k, tipo: String(t.tipo_mezzo || "A").toUpperCase() });
      }
      if (!annullato) setMezzi([...visti.values()].sort((a, b) => a.targa.localeCompare(b.targa)));
    })();
    return () => { annullato = true; };
  }, [cf]);

  const motrici = mezzi.filter((m) => m.tipo !== "R");
  const rimorchi = mezzi.filter((m) => m.tipo === "R");
  if (!motrici.length && !rimorchi.length) return null;

  const btn = (attivo: boolean) =>
    `rounded-lg border px-3 py-1.5 text-xs font-mono transition-colors ${
      attivo ? "border-emerald-400 bg-emerald-500/25 text-emerald-200" : "border-border bg-secondary/40 text-white/80 hover:bg-secondary/70"
    }`;

  return (
    <div className="rounded-lg border border-sky-400/30 bg-sky-400/5 p-2 space-y-1.5">
      <p className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-sky-200">
        <Truck className="h-3.5 w-3.5" /> Mezzi del trasportatore — un clic per sceglierli
      </p>
      {motrici.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-white/60 w-16">Motrice</span>
          {motrici.map((m) => (
            <button key={m.targa} type="button" className={btn(norm(targa) === m.targa)} onClick={() => onTarga(m.targa)}>
              {m.targa}
            </button>
          ))}
        </div>
      )}
      {rimorchi.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-white/60 w-16">Rimorchio</span>
          {rimorchi.map((m) => (
            <button
              key={m.targa}
              type="button"
              className={btn(norm(rimorchio) === m.targa)}
              onClick={() => onRimorchio(norm(rimorchio) === m.targa ? "" : m.targa)}
              title={norm(rimorchio) === m.targa ? "Clic di nuovo per togliere il rimorchio" : undefined}
            >
              {m.targa}
            </button>
          ))}
          <button type="button" className={btn(!rimorchio)} onClick={() => onRimorchio("")}>Nessuno</button>
        </div>
      )}
    </div>
  );
}
