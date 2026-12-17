import { useFormulariInTempoReale } from "@/hooks/useFormulariInTempoReale";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { toast } from "sonner";
import { type RentriCliente } from "@/lib/rentriVpsApi";
import { inviaFirmaRentri } from "@/services/rentriApi";
import { MNFIRFormComplete } from "@/components/fir/MNFIRFormComplete";
import { syncFirFinalToRegistryAndInventory } from "@/lib/firFinalSync";
import { payloadRentriDaBozza } from "@/lib/rentriPayloadDaBozza";
import { hasRentriEmission } from "@/lib/firWorkflowStatus";
import { CheckCircle2, FileText, Loader2, PenLine, RefreshCw, Search, Send, X } from "lucide-react";


const SHARED_POOL_USER_ID = "00000000-0000-0000-0000-000000000000";

interface Props {
  cliente: RentriCliente;
  societaId: string;
  tenantId: string;
  mnContext: string;
  /** Ricarica il serbatoio numeri nella console */
  onPoolChanged?: () => void;
}

type Draft = {
  id: string;
  numero_fir: string | null;
  status: string | null;
  user_id: string | null;
  codice_eer: string | null;
  quantita: number | null;
  produttore_denominazione: string | null;
  destinatario_denominazione: string | null;
  trasportatore_denominazione: string | null;
  produttore_codice_fiscale: string | null;
  destinatario_codice_fiscale: string | null;
  trasportatore_codice_fiscale: string | null;
  trasportatore_iscrizione_albo: string | null;
  descrizione_rifiuto: string | null;
  stato_fisico: string | null;
  unita_misura: string | null;
  produttore_indirizzo: string | null;
  destinatario_indirizzo: string | null;
  created_at: string;
};

type PoolRow = {
  id: string;
  fir_number: string;
  status: string;
  user_id: string | null;
};

export function RentriBozzePanel({ cliente, societaId, tenantId, mnContext, onPoolChanged }: Props) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [pool, setPool] = useState<PoolRow[]>([]);
  const [nomeByUid, setNomeByUid] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Draft | null>(null);
  const [search, setSearch] = useState("");

  const load = async (silenzioso?: unknown) => {
    const muto = silenzioso === true;
    if (!muto) setLoading(true);
    try {
      const [{ data: forms }, { data: poolRows }, { data: profs }] = await Promise.all([
        supabase
          .from("fir_forms")
          .select(
            "id, numero_fir, status, user_id, codice_eer, quantita, produttore_denominazione, destinatario_denominazione, trasportatore_denominazione, produttore_codice_fiscale, destinatario_codice_fiscale, trasportatore_codice_fiscale, trasportatore_iscrizione_albo, descrizione_rifiuto, stato_fisico, unita_misura, produttore_indirizzo, destinatario_indirizzo, created_at, form_data",
          )
          .eq("tenant_id", tenantId)
          .eq("status", "bozza")
          .eq("deleted_by_user", false)
          .order("created_at", { ascending: false })
          .limit(300),
        supabase
          .from("fir_number_pool")
          .select("id, fir_number, status, user_id")
          .eq("societa_id", societaId)
          .order("fir_number", { ascending: true })
          .limit(500),
        supabase.from("profiles").select("id, user_id, nome, cognome").limit(1000),
      ]);
      // Un formulario già registrato sul RENTRI non è più una bozza.
      setDrafts(((forms ?? []) as any[]).filter((f) => !hasRentriEmission(f.form_data)) as any);
      setPool((poolRows ?? []) as any);
      const map: Record<string, string> = {};
      for (const u of (profs ?? []) as any[]) {
        const label = [u.nome, u.cognome].filter(Boolean).join(" ").trim();
        if (!label) continue;
        if (u.user_id) map[u.user_id] = label;
        map[u.id] = map[u.id] ?? label;
      }
      setNomeByUid(map);
    } catch (e: any) {
      if (!muto) toast.error("Errore caricamento bozze: " + (e?.message || ""));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, societaId]);

  // Stesso elenco su tutti i PC; fermo mentre si lavora su una bozza.
  useFormulariInTempoReale(() => { if (!editing && !busyId) void load(true); });

  /** Numeri selezionabili: liberi + già assegnati a dipendenti/ufficio */
  const opzioniNumeri = useMemo(() => {
    return pool.map((p) => {
      const assegnatoA =
        p.status !== "available" && p.user_id && p.user_id !== SHARED_POOL_USER_ID
          ? nomeByUid[p.user_id] ?? "Ufficio / admin"
          : null;
      return {
        value: p.fir_number,
        libero: !assegnatoA,
        label: assegnatoA
          ? `⚠️ ${p.fir_number} — assegnato a ${assegnatoA} (l'assegnazione verrà tolta al dipendente)`
          : `${p.fir_number} — libero`,
      };
    });
  }, [pool, nomeByUid]);

  const draftsFiltrate = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return drafts;
    const terms = q.split(/\s+/);
    return drafts.filter((d) => {
      const hay = [
        d.numero_fir,
        d.codice_eer,
        d.descrizione_rifiuto,
        d.produttore_denominazione,
        d.destinatario_denominazione,
        d.trasportatore_denominazione,
        d.produttore_codice_fiscale,
        d.destinatario_codice_fiscale,
        d.trasportatore_codice_fiscale,
        new Date(d.created_at).toLocaleDateString("it-IT"),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [drafts, search]);

  const cambiaNumero = async (draft: Draft, numero: string) => {
    const opt = opzioniNumeri.find((o) => o.value === numero);
    const msg = opt?.libero
      ? `Assegnare il numero ${numero} a questa bozza?`
      : `Il numero ${numero} è già assegnato a un dipendente.\nProseguendo l'assegnazione verrà TOLTA al dipendente (la sua bozza sarà archiviata) e il numero passerà a questa bozza.\n\nConfermi?`;
    if (!window.confirm(msg)) return;
    setBusyId(draft.id);
    try {
      const { error } = await supabase.rpc("admin_set_fir_number" as never, {
        p_form_id: draft.id,
        p_numero_fir: numero,
      } as never);
      if (error) throw error;
      toast.success(`Numero ${numero} assegnato alla bozza`);
      await load();
      onPoolChanged?.();
    } catch (e: any) {
      toast.error("Errore assegnazione numero: " + (e?.message || ""));
    } finally {
      setBusyId(null);
    }
  };

  /** Bozza → FIR operativo: crea il movimento a registro e aggiorna le giacenze. */
  const caricaNelSistema = async (d: Draft) => {
    if (!d.numero_fir) {
      toast.error("Assegna prima un numero FIR alla bozza");
      return;
    }
    if (!window.confirm(`Caricare nel sistema il formulario ${d.numero_fir}?\nVerrà creato il movimento a registro e aggiornate le giacenze.`)) return;
    setBusyId(d.id);
    try {
      const { error: upErr } = await supabase
        .from("fir_forms")
        .update({ status: "completato", completed_at: new Date().toISOString() } as never)
        .eq("id", d.id);
      if (upErr) throw upErr;
      const res = await syncFirFinalToRegistryAndInventory({ firId: d.id, effettivo: false });
      if (res.warning) throw new Error(res.warning);
      if (res.registryApplicable && !res.registry) throw new Error("Nessun movimento creato a registro: controlla i codici fiscali di produttore/destinatario");
      toast.success(
        !res.registryApplicable
          ? `FIR ${d.numero_fir} caricato (cliente terzo: nessun registro Multy/Niyol interessato)`
          : res.inventory
          ? `FIR ${d.numero_fir} caricato: registro e giacenze aggiornati`
          : `FIR ${d.numero_fir} caricato a registro (giacenze non interessate)`
      );
      await load();
      onPoolChanged?.();
    } catch (e: any) {
      toast.error("Errore caricamento: " + (e?.message || String(e)));
    } finally {
      setBusyId(null);
    }
  };


  const inviaARentri = async (d: Draft) => {
    if (!d.numero_fir) {
      toast.error("Assegna prima un numero FIR alla bozza");
      return;
    }
    if (!window.confirm(`Inviare a RENTRI il formulario ${d.numero_fir}? L'operazione è definitiva.`)) return;
    setBusyId(d.id);
    try {
      // Stessi dati e stesso convertitore del formulario standard: la bozza
      // viene riletta per intero dal database (conducente, targa, data e ora,
      // cantiere, autorizzazioni…). Prima questa scheda usava il convertitore
      // del modulo alternativo, che non trova quei campi e rifiutava l'invio
      // con «Conducente: scrivi nome e cognome» anche a formulario completo.
      const { data: riga, error: errRiga } = await supabase.from("fir_forms").select("*").eq("id", d.id).maybeSingle();
      if (errRiga || !riga) throw new Error("Bozza non trovata: aggiorna l'elenco e riprova");
      const extra = ((riga as any).form_data ?? {}) as Record<string, any>;
      if (hasRentriEmission(extra)) {
        toast.info(`Il formulario ${d.numero_fir} risulta già inviato al RENTRI`);
        await load();
        return;
      }
      if (extra.formato_fir === "cartaceo") throw new Error("Formulario cartaceo: nessun invio al RENTRI");
      const payload = await payloadRentriDaBozza(cliente, riga as any);
      // Passa sempre dal servizio canonico: il solo HTTP 202 o la presenza del
      // numero sul RENTRI non certificano la firma di partenza.
      const res = await inviaFirmaRentri({ societaId: cliente, payloadFir: payload });
      const identificativoUfficiale = String(res.firId || res.numero_fir || "").trim();
      if (!identificativoUfficiale) {
        toast.error("Partenza non confermata dal RENTRI: manca l’identificativo ufficiale. Il FIR resta in bozza.");
        return;
      }
      const partenzaConfermata = (res as any).gia_partito === true;
      const diario = Array.isArray(extra.diario) ? extra.diario : [];
      await supabase
        .from("fir_forms")
        .update({
          ...(partenzaConfermata ? { status: "inviato", submitted_at: new Date().toISOString() } : {}),
          form_data: {
            ...extra,
            diario: [...diario, {
              autore: "ufficio",
              azione: partenzaConfermata
                ? "partenza confermata dal RENTRI"
                : "formulario registrato sul RENTRI: partenza ancora da firmare",
              ora: new Date().toISOString(),
            }],
            rentri_fir_id: identificativoUfficiale,
            rentri_retry_pending: false,
            rentri_retry_since: null,
          },
        } as never)
        .eq("id", d.id);
      if ((res as any).trasporto_errore) toast.warning(`Dati di trasporto non acquisiti dal RENTRI: ${(res as any).trasporto_errore}`);
      if (!partenzaConfermata) toast.warning("Formulario registrato sul RENTRI. La partenza NON è ancora firmata: completa la firma nell'app RENTRI.");
      toast.success(`Formulario ${d.numero_fir} inviato a RENTRI`);
      await load();
      onPoolChanged?.();
    } catch (e: any) {
      toast.error("Errore invio: " + (e?.message || ""));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-card/60 border border-border/30 p-6 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-base font-display tracking-wider flex items-center gap-2">
            <FileText size={16} /> Bozze formulari ({draftsFiltrate.length}
            {search.trim() ? ` / ${drafts.length}` : ""})
          </h3>
          <button
            onClick={load}
            className="ml-auto flex items-center gap-2 px-3 py-1.5 rounded-lg bg-secondary text-xs font-semibold hover:bg-secondary/70"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Aggiorna
          </button>
        </div>
        <p className="text-xs text-muted-foreground">
          Modifica la bozza, assegna o cambia il numero FIR pescando dai numeri scaricati da RENTRI (compresi quelli già
          assegnati ai dipendenti) e invia direttamente da qui.
        </p>

        <div className="relative">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cerca per numero FIR, CER, produttore, destinatario, trasportatore, data…"
            className="w-full rounded-lg border border-border bg-background pl-9 pr-9 py-2 text-sm"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              aria-label="Pulisci ricerca"
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:bg-secondary text-muted-foreground"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="space-y-2 max-h-[560px] overflow-auto">
          {search.trim() && draftsFiltrate.length === 0 && (
            <p className="text-xs text-muted-foreground py-4 text-center">Nessuna bozza trovata per «{search}»</p>
          )}
          {draftsFiltrate.map((d) => (
            <div key={d.id} className="rounded-lg bg-secondary/30 border border-border/30 p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`font-mono text-sm font-bold ${d.numero_fir ? "text-foreground" : "text-amber-400"}`}>
                  {d.numero_fir || "SENZA NUMERO"}
                </span>
                <span className="text-xs text-muted-foreground">
                  {d.codice_eer || "—"} · {Number(d.quantita ?? 0).toLocaleString("it-IT")} {d.unita_misura || "kg"}
                </span>
                <span className="text-xs text-muted-foreground">
                  {d.produttore_denominazione || "—"} → {d.destinatario_denominazione || "—"}
                </span>
                <span className="ml-auto text-[11px] text-muted-foreground font-mono">
                  {new Date(d.created_at).toLocaleDateString("it-IT")}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  disabled={busyId === d.id}
                  value=""
                  onChange={(e) => {
                    const v = e.target.value;
                    e.target.value = "";
                    if (v) void cambiaNumero(d, v);
                  }}
                  className="rounded-lg border border-border bg-background px-3 py-1.5 text-sm min-w-[280px]"
                >
                  <option value="">{d.numero_fir ? "Cambia numero FIR…" : "Assegna numero FIR…"}</option>
                  {opzioniNumeri.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => setEditing(d)}
                  className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold"
                >
                  <PenLine size={14} /> Modifica
                </button>
                <button
                  onClick={() => inviaARentri(d)}
                  disabled={busyId === d.id}
                  className="flex items-center gap-2 rounded-lg bg-yellow-600 px-3 py-1.5 text-xs font-semibold text-background disabled:opacity-40"
                >
                  {busyId === d.id ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />} Invia a RENTRI
                </button>
                <button
                  onClick={() => caricaNelSistema(d)}
                  disabled={busyId === d.id}
                  className="flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
                  title="Carica il FIR come incompleto; giacenze invariate fino alla certificazione"
                >
                  {busyId === d.id ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />} Carica nel sistema
                </button>

              </div>
            </div>
          ))}
          {drafts.length === 0 && !loading && (
            <p className="text-sm text-muted-foreground">Nessuna bozza presente per questa società.</p>
          )}
        </div>
      </div>

      {editing && (
        <div className="fixed inset-0 z-[9999] flex items-start justify-center bg-black/70 p-4 overflow-auto" onClick={() => setEditing(null)}>
          <div
            className="w-full max-w-6xl rounded-xl border border-border bg-card p-4 my-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-bold">Modifica bozza {editing.numero_fir || "senza numero"}</h3>
              <button
                type="button"
                onClick={() => {
                  setEditing(null);
                  void load();
                }}
                className="rounded border border-border bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground"
              >
                ✕ Chiudi
              </button>
            </div>
            <MNFIRFormComplete key={editing.id} firFormId={editing.id} tenantId={tenantId} mnContext={mnContext} enableFatturazione />
          </div>
        </div>
      )}
    </div>
  );
}
