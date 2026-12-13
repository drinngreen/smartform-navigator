import { useMemo, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/lib/supabaseClient";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { completezza, trovaDoppioni, type Ditta, type Gruppo } from "@/lib/ditteDoppioni";

/**
 * Riordino dell'archivio ditte: gruppi di schede che sono probabilmente la stessa ditta. Per ogni gruppo si sceglie la
 * scheda da tenere (proposta: la più completa) e si conferma l'unione. Nel database, in un'unica operazione:
 * unità locali, cantieri, autorizzazioni, targhe, autisti, documenti e contatti passano alla scheda tenuta, i dati
 * che le mancano vengono presi dalle altre, l'indirizzo diverso di un doppione diventa una sua unità locale, e i
 * doppioni vengono disattivati (non cancellati: restano con la nota «unita in …»). I formulari già emessi non cambiano.
 */
export function DoppioniDitteDialog({ ditte, onClose, onDone }: { ditte: Ditta[]; onClose: () => void; onDone: () => void }) {
  const gruppi = useMemo(() => trovaDoppioni(ditte), [ditte]);
  const [scelta, setScelta] = useState<Record<string, string>>({});
  const [fatti, setFatti] = useState<Set<string>>(new Set());
  const [esclusi, setEsclusi] = useState<Record<string, Set<string>>>({});
  const [busy, setBusy] = useState("");
  const [q, setQ] = useState("");
  const visibili = gruppi.filter((g) => !fatti.has(g.chiave) && (!q || g.ditte.some((d) => d.ragione_sociale.toLowerCase().includes(q.toLowerCase()))));

  const unisci = async (g: Gruppo) => {
    const keep = scelta[g.chiave] ?? g.tenere; const fuori = esclusi[g.chiave] ?? new Set<string>();
    const drops = g.ditte.map((d) => d.id).filter((id) => id !== keep && !fuori.has(id));
    if (!drops.length) { toast.error("Lascia selezionata almeno un'altra scheda da unire"); return; }
    const tenuta = g.ditte.find((d) => d.id === keep)!;
    if (!window.confirm(`Unisco ${drops.length} ${drops.length === 1 ? "scheda" : "schede"} in «${tenuta.ragione_sociale}».\n\nUnità locali, cantieri, autorizzazioni, targhe, autisti, documenti e contatti passano a questa scheda; le altre vengono disattivate (restano nello storico). I formulari già emessi non cambiano.\n\nProcedo?`)) return;
    setBusy(g.chiave);
    try {
      const { data, error } = await (supabase as any).rpc("unisci_anagrafiche_mp", { keep, drops });
      if (error) throw error;
      const r = data as { unite: number; unita_locali_aggiunte: number };
      toast.success(`Unite ${r.unite} schede in «${tenuta.ragione_sociale}»${r.unita_locali_aggiunte ? `, ${r.unita_locali_aggiunte} indirizzi diventati unità locali` : ""}`);
      setFatti((s) => new Set(s).add(g.chiave)); onDone();
    } catch (e) { toast.error(`Unione non riuscita: ${(e as Error).message}`); }
    finally { setBusy(""); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-4xl max-h-[88vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Doppioni nell'archivio ditte ({gruppi.length - fatti.size})</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Ogni gruppo sono schede che sembrano la stessa ditta. Scegli quale tenere (è già proposta la più completa), togli la spunta a una scheda se non è davvero la stessa, poi «Unisci».</p>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca una ditta…" className="w-full rounded-md border border-border bg-card/60 px-3 py-2 text-sm" />
        <div className="space-y-3">
          {visibili.slice(0, 60).map((g) => {
            const keep = scelta[g.chiave] ?? g.tenere; const fuori = esclusi[g.chiave] ?? new Set<string>();
            return (
              <div key={g.chiave} className="rounded-lg border border-border/40 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs uppercase tracking-wider text-amber-300">{g.motivo} · {g.ditte.length} schede</span>
                  <Button size="sm" disabled={busy === g.chiave} onClick={() => void unisci(g)} className="bg-emerald-600 hover:bg-emerald-700">{busy === g.chiave ? "Unisco…" : "Unisci"}</Button>
                </div>
                {g.ditte.map((d) => (
                  <label key={d.id} className={`flex items-start gap-3 rounded-md px-2 py-1.5 text-sm ${d.id === keep ? "bg-emerald-500/10" : ""}`}>
                    <input type="radio" name={g.chiave} checked={d.id === keep} onChange={() => setScelta((s) => ({ ...s, [g.chiave]: d.id }))} title="Scheda da tenere" className="mt-1" />
                    <span className="flex-1">
                      <b>{d.ragione_sociale}</b> {d.id === keep && <span className="text-[10px] text-emerald-300 ml-1">da tenere</span>}
                      <span className="block text-xs text-muted-foreground">{[d.partita_iva || d.codice_fiscale || "senza P.IVA", [d.indirizzo, d.citta, d.provincia && `(${d.provincia})`].filter(Boolean).join(" "), d.email || d.pec].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span className="text-xs text-muted-foreground w-20 text-right">completa {completezza(d)}%</span>
                    {d.id !== keep && (
                      <input type="checkbox" checked={!fuori.has(d.id)} title="Unisci questa scheda" className="mt-1"
                        onChange={(e) => setEsclusi((s) => { const n = new Set(s[g.chiave] ?? []); if (e.target.checked) n.delete(d.id); else n.add(d.id); return { ...s, [g.chiave]: n }; })} />
                    )}
                  </label>
                ))}
              </div>
            );
          })}
          {!visibili.length && <p className="text-sm text-muted-foreground">Nessun doppione da sistemare.</p>}
          {visibili.length > 60 && <p className="text-xs text-muted-foreground">Ne vedi 60 alla volta: cerca una ditta o unisci questi per vedere gli altri.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
