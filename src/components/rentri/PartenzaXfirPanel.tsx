import { useEffect, useRef, useState } from "react";
import { Loader2, Smartphone, ShieldCheck, XCircle, Send } from "lucide-react";
import { toast } from "sonner";
import {
  startDepartureXfirFlow,
  type XfirProgress,
  type XfirCredential,
  type XfirResult,
} from "@/lib/rentriXfirPartenza";
import type { RentriCliente } from "@/lib/rentriVpsApi";

interface Props {
  cliente: RentriCliente;
  numeroFir: string;
  /** Dati di trasporto inviati solo se il FIR è ancora in InserimentoTrasportoIniziale */
  datiTrasporto?: Record<string, unknown>;
  codiceFiscale?: string;
  numIscrSito?: string;
  onPartito?: (r: XfirResult) => void;
}

/**
 * Partenza xFIR — firma remota ca-rentri con conferma sul dispositivo mobile.
 * Nessuna firma locale del digest: il certificato di interoperabilità serve
 * solo ad autenticare le API.
 */
export function PartenzaXfirPanel({ cliente, numeroFir, datiTrasporto, codiceFiscale, numIscrSito, onPartito }: Props) {
  const [progress, setProgress] = useState<XfirProgress | null>(null);
  const [result, setResult] = useState<XfirResult | null>(null);
  const [running, setRunning] = useState(false);
  const abort = useRef(false);
  const inCorso = useRef(false);
  const generazione = useRef(0);
  const [dispositivi, setDispositivi] = useState<XfirCredential[]>([]);
  const [puoVerificare, setPuoVerificare] = useState(false);
  const scelta = useRef<((id: string | null) => void) | null>(null);
  const verifica = useRef<((ok: boolean) => void) | null>(null);

  const interrompi = () => {
    abort.current = true;
    scelta.current?.(null);
    verifica.current?.(false);
  };

  useEffect(() => {
    // When the document, tenant or component changes, cancel the pending action.
    setProgress(null);
    setResult(null);
    setRunning(false);
    inCorso.current = false;
    return () => {
      generazione.current++;
      abort.current = true;
      scelta.current?.(null);
      verifica.current?.(false);
    };
  }, [cliente, numeroFir]);

  const attendiDispositivo = (credenziali: XfirCredential[]) => new Promise<string | null>((resolve) => {
    if (abort.current) { resolve(null); return; }
    scelta.current = (id) => {
      scelta.current = null;
      setDispositivi([]);
      resolve(id);
    };
    setDispositivi(credenziali);
  });

  const attendiConferma = (scadenza: number) => new Promise<boolean>((resolve) => {
    if (abort.current || Date.now() >= scadenza) { resolve(false); return; }
    const timer = setTimeout(() => verifica.current?.(false), Math.max(0, scadenza - Date.now()));
    verifica.current = (ok) => {
      clearTimeout(timer);
      verifica.current = null;
      setPuoVerificare(false);
      resolve(ok && !abort.current && Date.now() < scadenza);
    };
    setPuoVerificare(true);
  });

  const avvia = async () => {
    if (inCorso.current || result) return;
    inCorso.current = true;
    const g = generazione.current;
    const corrente = () => g === generazione.current;
    setRunning(true);
    setResult(null);
    abort.current = false;
    try {
      const r = await startDepartureXfirFlow({
        cliente,
        numeroFir,
        datiTrasporto,
        codiceFiscale,
        numIscrSito,
        onProgress: (p) => { if (corrente() && !abort.current) setProgress(p); },
        attendiConfermaMobile: attendiConferma,
        scegliCredenziale: attendiDispositivo,
        isAborted: () => !corrente() || abort.current,
      });
      if (!corrente()) return;
      setResult(r);
      if (abort.current) return;
      if (r.ok) {
        toast.success(`FIR ${numeroFir} firmato e partito (${r.statoFinale}).`);
        onPartito?.(r);
      } else {
        toast.error(r.errore || "Firma non completata");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (corrente()) {
        setResult({ ok: false, statoFinale: 'DA_VERIFICARE', sessione: { numero_fir: numeroFir, log: [] }, errore: 'Sessione interrotta. Verifica lo stato ufficiale.' });
        toast.error(msg);
      }
    } finally {
      if (corrente()) {
        inCorso.current = false;
        setRunning(false);
        setDispositivi([]);
        setPuoVerificare(false);
      }
    }
  };

  const attesa = running && progress?.fase === "attesa-conferma";

  return (
    <div className="space-y-3 rounded-xl border border-border/50 bg-card/60 p-4">
      <div className="flex items-center gap-2">
        <ShieldCheck size={16} className="text-primary" />
        <h3 className="text-sm font-semibold">Partenza xFIR — firma remota RENTRI</h3>
      </div>
      <p className="text-xs text-muted-foreground">
        Conferma la notifica sul dispositivo abilitato, poi verifica qui. Dragon invia la firma senza ripetizioni automatiche.
        Il FIR risulta partito solo quando il RENTRI riporta <strong>InserimentoAccettazione</strong>.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={avvia}
          disabled={running || !!result}
          className="flex items-center gap-2 rounded-lg border border-primary bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-all hover:bg-primary/80 disabled:opacity-40"
        >
          {running ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
          Firma e invia partenza
        </button>

        {attesa && puoVerificare && (
          <button
            onClick={() => verifica.current?.(true)}
            className="flex items-center gap-2 rounded-lg border border-primary px-3 py-2 text-xs font-semibold"
          >
            <ShieldCheck size={14} /> Verifica conferma
          </button>
        )}
        {running && (
          <button
            onClick={interrompi}
            className="flex items-center gap-2 rounded-lg border border-border/50 px-3 py-2 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            <XCircle size={14} /> Interrompi
          </button>
        )}
      </div>

      {dispositivi.length > 0 && (
        <div className="space-y-2 rounded-lg border p-3 text-xs">
          <p>Seleziona il dispositivo di firma autorizzato.</p>
          {dispositivi.map((d) => (
            <button type="button" key={d.credentials_id} onClick={() => scelta.current?.(d.credentials_id)}
              className="block rounded-lg border border-border px-3 py-2 text-left">
              {d.description || d.credentials_id}
            </button>
          ))}
        </div>
      )}

      {progress && (
        <div
          className={`rounded-lg border p-3 text-xs ${
            attesa
              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
              : progress.fase === "errore"
                ? "border-red-500/30 bg-red-500/10 text-red-300"
                : "border-border/40 bg-secondary/40 text-muted-foreground"
          }`}
        >
          <div className="flex items-center gap-2 font-semibold">
            {attesa ? <Smartphone size={14} /> : running ? <Loader2 size={14} className="animate-spin" /> : null}
            {progress.messaggio}
          </div>
          {attesa && (
            <div className="mt-1 space-y-0.5 font-mono text-[11px]">
              <div>Dispositivo: {progress.device || "—"}</div>
              <div>Tempo massimo: {progress.scadenzaSecondi ?? 0}s</div>
            </div>
          )}
        </div>
      )}

      {result && (
        <div
          className={`rounded-lg border p-3 text-xs font-mono ${
            result.ok
              ? "border-green-500/30 bg-green-500/10 text-green-300"
              : "border-red-500/30 bg-red-500/10 text-red-300"
          }`}
        >
          <div className="mb-1 font-semibold">Stato RENTRI: {result.statoFinale || "—"}</div>
          {result.errore && <div>{result.errore}</div>}
          {!result.ok && <div>Verifica lo stato ufficiale del formulario prima di qualsiasi nuovo invio.</div>}
          {result.codiceErrore && <div className="opacity-70">Codice: {result.codiceErrore}</div>}
          <div className="mt-1 opacity-70">Passaggi registrati: {result.sessione.log.length}</div>
        </div>
      )}
    </div>
  );
}

