import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileEdit, Loader2, Printer, RefreshCw, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MNFIRFormComplete } from "@/components/fir/MNFIRFormComplete";
import { supabase } from "@/lib/supabaseClient";
import { caricaBozzeUsabiliCartaceo, type BozzaUsabile } from "@/lib/bozzeUsabiliCartaceo";
import { hasRentriEmission } from "@/lib/firWorkflowStatus";
import { printOfficialFir } from "@/lib/firOfficialPrint";
import { apriFinestraStampa } from "@/lib/finestraStampa";
import { useFormulariInTempoReale } from "@/hooks/useFormulariInTempoReale";
import { resolveFirQrDataUrl } from "@/lib/firPrintDecorations";
import {
  apriCartaceoDaNumero, blocchiCartaceoVeloce, numeriVidimatiLiberi, vidimaEApriCartaceo,
  NumeroVidimatoNonAperto, type CartaceoVeloce,
} from "@/lib/cartaceoVeloce";

const dataIt = (v: string) => {
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
};
const numeroLeggibile = (n: string) => n.replace(/^([A-Z]{5})(\d{6})([A-Z]{2})$/, "$1 $2 $3");
const etichetta = (b: BozzaUsabile) =>
  `${numeroLeggibile(b.numero)} · bozza del ${dataIt(b.created_at)}` +
  (b.compilata ? ` · ${[b.produttore_denominazione, b.codice_eer].filter(Boolean).join(" · ")}` : " · vuota");

/**
 * Formulari cartacei dall'ufficio: nuovo formulario oppure una bozza mai arrivata
 * al RENTRI (numero inutilizzato) da compilare e stampare. Nessun invio al RENTRI.
 */
export function NuovoFirCartaceoBox({ tenantId, mnContext }: { tenantId: string; mnContext: "multyproget" | "niyol" }) {
  const [aperto, setAperto] = useState<null | "nuovo" | string>(null);
  const [scelta, setScelta] = useState("");
  const [stampando, setStampando] = useState(false);
  const qc = useQueryClient();
  const chiave = ["bozze-usabili-cartaceo", tenantId];

  // Cartacei veloci: vidimazione sul momento, formulario aperto con il suo QR ufficiale.
  const blocchi = blocchiCartaceoVeloce(mnContext);
  const [blocco, setBlocco] = useState(blocchi[0]?.code ?? "");
  const [numeroLibero, setNumeroLibero] = useState("");
  const [veloce, setVeloce] = useState<CartaceoVeloce | null>(null);
  const [lavoro, setLavoro] = useState<null | "vidima" | "numero" | "qr">(null);
  const chiaveLiberi = ["cartacei-veloci-numeri-liberi", mnContext];
  const liberi = useQuery({ queryKey: chiaveLiberi, queryFn: () => numeriVidimatiLiberi(mnContext), staleTime: 30_000, retry: false });

  const apriVeloce = (r: CartaceoVeloce) => {
    setVeloce(r);
    setAperto(r.draftId);
    setNumeroLibero("");
    void qc.invalidateQueries({ queryKey: chiaveLiberi });
    if (r.qr) toast.success(`Formulario ${r.numero} pronto con QR ufficiale RENTRI`, { id: "cartaceo-veloce" });
    else toast.warning(`Formulario ${r.numero} aperto, ma il RENTRI non ha restituito il QR: riprova con «Rileggi QR» prima di stampare.`, { id: "cartaceo-veloce", duration: 12000 });
  };

  const vidimaOra = async () => {
    if (lavoro || !blocco) return;
    if (!window.confirm(`Vidimare adesso un nuovo numero sul RENTRI (blocco ${blocco})? Il numero viene consumato dal blocco.`)) return;
    setLavoro("vidima");
    try {
      apriVeloce(await vidimaEApriCartaceo({ tenantId, mnContext, blocco, onProgress: (msg) => toast.info(msg, { id: "cartaceo-veloce" }) }));
    } catch (e: any) {
      if (e instanceof NumeroVidimatoNonAperto) void qc.invalidateQueries({ queryKey: chiaveLiberi });
      toast.error(String(e?.message ?? "Vidimazione non riuscita"), { id: "cartaceo-veloce", duration: 15000 });
    } finally {
      setLavoro(null);
    }
  };

  const usaNumeroLibero = async () => {
    if (lavoro || !numeroLibero) return;
    setLavoro("numero");
    try {
      apriVeloce(await apriCartaceoDaNumero({ numero: numeroLibero, tenantId, mnContext }));
    } catch (e: any) {
      toast.error("Formulario non aperto: " + String(e?.message ?? "errore sconosciuto"), { duration: 12000 });
    } finally {
      setLavoro(null);
    }
  };

  const rileggiQr = async () => {
    if (lavoro || !veloce) return;
    setLavoro("qr");
    try {
      const qr = await resolveFirQrDataUrl(veloce.numero, mnContext === "niyol" ? "niyol" : "multy");
      if (qr) { setVeloce({ ...veloce, qr }); toast.success("QR ufficiale RENTRI ricevuto"); }
      else toast.warning("Il RENTRI non ha ancora restituito il QR di questo numero.");
    } finally {
      setLavoro(null);
    }
  };

  const bozze = useQuery({
    queryKey: chiave,
    queryFn: () => caricaBozzeUsabiliCartaceo(tenantId, mnContext),
    staleTime: 30_000,
    retry: false,
  });
  // Stesso elenco su tutti i PC: una bozza scelta da un ufficio sparisce agli altri.
  useFormulariInTempoReale(() => { if (!stampando && !aperto) void qc.invalidateQueries({ queryKey: chiave }); });

  const elenco = bozze.data ?? [];
  const selezionata = elenco.find((b) => b.id === scelta) ?? null;

  const stampa = async () => {
    if (!selezionata) return;
    // Aperta subito al clic, prima delle letture: dopo un'attesa il browser la bloccherebbe.
    const finestra = apriFinestraStampa();
    setStampando(true);
    try {
      const { data: riga, error } = await supabase.from("fir_forms").select("*").eq("id", selezionata.id).maybeSingle();
      if (error) throw error;
      if (!riga || (riga as any).deleted_by_user) throw new Error("Bozza non più disponibile");
      if (String((riga as any).status) !== "bozza" || hasRentriEmission((riga as any).form_data)) {
        throw new Error("Questa bozza nel frattempo è stata inviata al RENTRI: scegline un'altra");
      }
      await printOfficialFir({
        finestra,
        draft: riga as any,
        numeroFir: (riga as any).numero_fir,
        cliente: mnContext === "niyol" ? "niyol" : "multy",
        allowWithoutQr: true,
        onMissingQr: () => toast.warning("Stampa senza QR RENTRI: vidimazione non verificata. Questa stampa non certifica la validità del documento di viaggio.", { duration: 12000 }),
      });
      // Solo dopo la stampa il numero diventa cartaceo e non viene più proposto.
      const { error: errSalva } = await supabase
        .from("fir_forms")
        .update({ form_data: { ...(((riga as any).form_data as Record<string, any>) ?? {}), formato_fir: "cartaceo" } } as any)
        .eq("id", selezionata.id);
      if (errSalva) throw errSalva;
      toast.success(`Formulario ${numeroLeggibile(selezionata.numero)} pronto per la stampa: ora è tra i cartacei`);
      setScelta("");
      await qc.invalidateQueries({ queryKey: chiave });
    } catch (e: any) {
      finestra.chiudi();
      const msg = String(e?.message ?? "errore sconosciuto");
      toast.error(
        /QR ufficiale/i.test(msg)
          ? "Stampa non riuscita: il codice QR di vidimazione si legge dal RENTRI e in questo momento il RENTRI non lo restituisce per questa società. Il formulario non è stato modificato."
          : "Stampa non riuscita: " + msg,
        { duration: 12000 },
      );
    } finally {
      setStampando(false);
    }
  };

  if (aperto) {
    return (
      <div className="rounded-2xl border border-amber-500/30 bg-card/60 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-amber-300">
            {aperto === "nuovo" ? "Nuovo FIR cartaceo" : veloce ? `Cartaceo veloce ${veloce.numero}` : `FIR cartaceo da bozza ${selezionata ? numeroLeggibile(selezionata.numero) : ""}`}
          </p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => { setAperto(null); setScelta(""); setVeloce(null); void qc.invalidateQueries({ queryKey: chiave }); }}
            className="gap-1"
          >
            <X className="h-4 w-4" /> Chiudi
          </Button>
        </div>
        {veloce && (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-amber-500/30 bg-background/40 p-3">
            {veloce.qr ? (
              <img src={veloce.qr} alt={`QR ufficiale RENTRI ${veloce.numero}`} className="h-28 w-28 rounded bg-white p-1" />
            ) : (
              <div className="flex h-28 w-28 items-center justify-center rounded border border-dashed border-red-400/60 text-center text-[11px] text-red-300">QR non ricevuto</div>
            )}
            <div className="min-w-[220px] flex-1 space-y-1">
              <p className="font-mono text-base font-bold text-foreground">{veloce.numero}</p>
              <p className="text-xs text-muted-foreground">
                {veloce.qr
                  ? "Numero vidimato e QR ufficiale letto dal RENTRI. Compila il formulario qui sotto e premi «SALVA E STAMPA FIR CARTACEO»."
                  : "Numero vidimato, ma il RENTRI non ha restituito il QR. Senza QR la stampa non attesta la vidimazione: rileggilo prima di stampare."}
              </p>
              {!veloce.qr && (
                <Button size="sm" variant="outline" onClick={() => void rileggiQr()} disabled={lavoro !== null} className="gap-1 border-amber-500/40 text-amber-200">
                  {lavoro === "qr" ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Rileggi QR
                </Button>
              )}
            </div>
          </div>
        )}
        {aperto === "nuovo" ? (
          <MNFIRFormComplete tenantId={tenantId} mnContext={mnContext} creationMode initialFormato="cartaceo" />
        ) : (
          <MNFIRFormComplete key={aperto} tenantId={tenantId} mnContext={mnContext} firFormId={aperto} initialFormato="cartaceo" />
        )}
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-amber-500/30 bg-card/60 p-4 space-y-3">
      <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 space-y-3">
        <div>
          <p className="flex items-center gap-2 text-base font-semibold text-amber-300"><Zap className="h-4 w-4" /> Cartacei veloci</p>
          <p className="text-xs text-muted-foreground">
            Vidima un numero sul RENTRI in questo momento, apre il formulario da compilare con il suo QR ufficiale e lo stampa. Un numero per volta.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {blocchi.length > 1 && (
            <select
              aria-label="Blocco di vidimazione"
              value={blocco}
              onChange={(e) => setBlocco(e.target.value)}
              disabled={lavoro !== null}
              className="h-11 rounded-md border border-amber-500/40 bg-input px-3 text-sm text-foreground"
            >
              {blocchi.map((b) => <option key={b.code} value={b.code}>{b.code} — {b.label}</option>)}
            </select>
          )}
          <Button
            onClick={() => void vidimaOra()}
            disabled={lavoro !== null || !blocco}
            className="h-11 gap-2 px-6 text-base font-semibold bg-amber-500 text-black hover:bg-amber-400"
          >
            {lavoro === "vidima" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Zap className="h-5 w-5" />} VIDIMA ORA E COMPILA
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Numero già vidimato"
            value={numeroLibero}
            onChange={(e) => setNumeroLibero(e.target.value)}
            disabled={lavoro !== null || liberi.isLoading || (liberi.data ?? []).length === 0}
            className="h-10 min-w-[260px] rounded-md border border-amber-500/40 bg-input px-3 text-sm text-foreground disabled:opacity-60"
          >
            <option value="">
              {liberi.isLoading ? "Cerco i numeri già vidimati…"
                : liberi.isError ? "Elenco numeri non disponibile"
                : (liberi.data ?? []).length === 0 ? "Nessun numero già vidimato libero"
                : `Numero già vidimato (${(liberi.data ?? []).length} liberi)`}
            </option>
            {(liberi.data ?? []).map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
          <Button
            variant="outline"
            onClick={() => void usaNumeroLibero()}
            disabled={lavoro !== null || !numeroLibero}
            className="h-10 gap-2 border-amber-500/40 text-amber-200 hover:bg-amber-500/10"
          >
            {lavoro === "numero" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileEdit className="h-4 w-4" />} Compila con questo numero
          </Button>
        </div>
      </div>
      <div>
        <p className="text-sm font-semibold text-amber-300">Usa una bozza mai arrivata al RENTRI come formulario cartaceo</p>
        <p className="text-xs text-muted-foreground">
          Numeri mai inviati e mai comparsi in registri, movimenti o letture del RENTRI, dalla bozza più vecchia.
        </p>
        <p className="text-xs text-muted-foreground">Stampa con QR ufficiale quando disponibile; senza QR se RENTRI non lo restituisce. Senza QR la vidimazione non è verificata.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[280px] flex-1 max-w-xl">
          <select
            aria-label="Bozze mai arrivate al RENTRI"
            value={selezionata ? scelta : ""}
            onChange={(e) => setScelta(e.target.value)}
            disabled={bozze.isLoading || elenco.length === 0}
            className="h-11 w-full rounded-md border border-amber-500/40 bg-input px-3 text-sm text-foreground disabled:opacity-60"
          >
            <option value="">
              {bozze.isLoading ? "Cerco le bozze inutilizzate…"
                : bozze.isError ? "Elenco non disponibile"
                : elenco.length === 0 ? "Nessuna bozza inutilizzata"
                : `Scegli una bozza (${elenco.length} disponibili, dalla più vecchia)`}
            </option>
            {elenco.map((b) => (
              <option key={b.id} value={b.id}>{etichetta(b)}</option>
            ))}
          </select>
        </div>
        <Button
          onClick={() => void stampa()}
          disabled={!selezionata || stampando}
          className="h-11 gap-2 px-6 text-base font-semibold bg-amber-500 text-black hover:bg-amber-400"
        >
          {stampando ? <Loader2 className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />} STAMPA FORMULARIO
        </Button>
        <Button
          variant="outline"
          onClick={() => selezionata && setAperto(selezionata.id)}
          disabled={!selezionata || stampando}
          className="h-11 gap-2 border-amber-500/40 text-amber-200 hover:bg-amber-500/10"
        >
          <FileEdit className="h-4 w-4" /> Apri e compila
        </Button>
        <Button variant="ghost" size="sm" onClick={() => void bozze.refetch()} disabled={bozze.isFetching} className="gap-1">
          {bozze.isFetching ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Aggiorna
        </Button>
      </div>
      {bozze.isError && (
        <p className="text-xs text-red-300">
          Non riesco a controllare se i numeri sono già stati usati, quindi non ne propongo nessuno: {String((bozze.error as any)?.message ?? "")}
        </p>
      )}
      <Button onClick={() => setAperto("nuovo")} variant="outline" className="gap-2 border-amber-500/40 text-amber-200 hover:bg-amber-500/10">
        <Printer className="h-4 w-4" /> Nuovo FIR cartaceo (compila e stampa)
      </Button>
    </div>
  );
}
