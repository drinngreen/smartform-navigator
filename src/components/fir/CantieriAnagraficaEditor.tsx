import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { registraDettagliSoggetto } from "@/lib/anagraficaAutoRegistrazione";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export interface CantieriEditorHandle { salva: () => Promise<boolean> }

/** I cantieri restano separati dalla sede aziendale e non vengono cancellati. */
export const CantieriAnagraficaEditor = forwardRef<CantieriEditorHandle, { clienteId: string; tenantId: string | null }>(
  ({ clienteId, tenantId }, ref) => {
    const [esistenti, setEsistenti] = useState<any[]>([]);
    const [form, setForm] = useState({ indirizzo: "", comune: "", provincia: "", cap: "" });
    useEffect(() => {
      setForm({ indirizzo: "", comune: "", provincia: "", cap: "" });
      let annullato = false;
      void (async () => {
        const { data, error } = await supabase.from("cliente_cantieri").select("id,denominazione,indirizzo,comune,provincia").eq("cliente_id", clienteId).order("denominazione");
        if (annullato) return;
        if (error) toast.error("Impossibile leggere i cantieri: " + error.message);
        setEsistenti(data ?? []);
      })();
      return () => { annullato = true; };
    }, [clienteId]);
    useImperativeHandle(ref, () => ({ salva: async () => {
      if (!form.indirizzo.trim()) {
        if (form.comune || form.provincia || form.cap) { toast.error("Scrivi l'indirizzo del cantiere"); return false; }
        return true;
      }
      if (!tenantId) { toast.error("Anagrafica non ancora caricata"); return false; }
      try {
        await registraDettagliSoggetto({ id: clienteId, ragione_sociale: "" }, tenantId, { cantiere: {
          indirizzo: form.indirizzo.trim(), comune: form.comune.trim(), provincia: form.provincia.trim().toUpperCase(), cap: form.cap.trim(),
        } });
        return true;
      } catch (e: any) { toast.error("Cantiere non salvato: " + e.message); return false; }
    } }), [clienteId, tenantId, form]);
    return <div className="space-y-3 border-t pt-3">
      <h3 className="text-sm font-semibold">Cantieri / luoghi di produzione</h3>
      {esistenti.map((c) => <p key={c.id} className="text-xs">{[c.denominazione, c.indirizzo, c.comune, c.provincia].filter(Boolean).join(" · ")}</p>)}
      <p className="text-xs text-muted-foreground">Aggiungi un cantiere; verrà salvato insieme all'anagrafica.</p>
      <div className="grid grid-cols-2 gap-3">{([
        ["indirizzo", "Indirizzo cantiere"], ["comune", "Comune cantiere"], ["provincia", "Provincia cantiere"], ["cap", "CAP cantiere"],
      ] as const).map(([key, label]) => <div key={key}><Label htmlFor={`modifica-cantiere-${key}`} className="text-xs">{label}</Label><Input id={`modifica-cantiere-${key}`} value={form[key]} onChange={(e) => setForm((p) => ({ ...p, [key]: e.target.value }))} /></div>)}</div>
    </div>;
  },
);
CantieriAnagraficaEditor.displayName = "CantieriAnagraficaEditor";