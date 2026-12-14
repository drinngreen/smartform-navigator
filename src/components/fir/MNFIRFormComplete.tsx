import { useState, useEffect, useRef, useCallback } from "react";
import { useLocation } from "react-router-dom";
import { supabase } from "@/lib/supabaseClient";
import { registraAnagraficheFormulario, descriviEsitoRegistrazione } from "@/lib/anagraficaAutoRegistrazione";
import { resolveWorkflowStatus, isFalseSubmitted } from "@/lib/firWorkflowStatus";
import { classifyRentriDeparture } from "@/lib/rentriFirStatus";

import { Save, Send, Plus, ChevronDown, ChevronRight, FileText, Shield, MapPin, Scale, Search, Download, Eraser, Receipt, RotateCcw, Printer, CheckCircle2 } from "lucide-react";
import { resolveFirQrDataUrl } from "@/lib/firPrintDecorations";
import { TIPI_AUTORIZZAZIONE_UFFICIALI } from "@/data/tipiAutorizzazione";
import { printOfficialFir } from "@/lib/firOfficialPrint";

import { useMNFIRForms } from "@/hooks/useMNFIRForms";
import { mapStoreToDatabaseFields } from "@/hooks/useFIRForms";
import { STATI_FISICI_OPTIONS } from "@/data/statiFisici";
import { useMNFIRStore, mnInitialFIRData } from "@/stores/mnFirStore";
import { initializeMNFIRCreation } from "@/lib/initializeMNFIRCreation";
import { FIR_FIELD_LABELS, type FIRDataStore } from "@/stores/firStore";
import { useFormBridgeFields } from "@/hooks/useFormBridge";
import { useZoliDarkLemonWidgetStore } from "@/stores/zoliDarkLemonWidgetStore";
import zoliLemonIcon from "@/assets/zoli-dark-lemon-icon.png";
import { useFIRNumberPool } from "@/hooks/useFIRNumberPool";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { inviaFirmaRentri, resolveSocietaId, chiudiFirRentri, getRentriPdf, RentriSubmissionError } from "@/services/rentriApi";
import { toRentriPdfPreviewSrc } from "@/lib/rentriMedia";
import { isRentriConnectivityError, ricercaFir } from "@/lib/rentriVpsApi";
import { leggiChiusuraDestinatario } from "@/lib/firChiusuraDestinatarioRentri";

import { findConfirmedFirEmission } from "@/lib/rentriHistory";
import { FirFormatoSelector } from "@/components/fir/FirFormatoSelector";
import { generateFIRSummaryPdf } from "@/lib/firSummaryPdf";
import { DESTINATARI, type Soggetto } from "@/data/anagrafiche";
import { PresetAziendaSelector } from "@/components/fir/PresetAziendaSelector";
import { autoValidateByLabel } from "@/lib/fieldValidation";
import { CerPickerField } from "@/components/fir/CerPickerField";
import { HpSelector } from "@/components/fir/HpSelector";

import { syncFirFinalToRegistryAndInventory, COMPANY_PRESETS, MULTY_TENANT_ID_CONST, NIYOL_TENANT_ID_CONST } from "@/lib/firFinalSync";
import { getTenantConfig } from "@/lib/rentriBlockCodes";
import { mapStoreToRentriFirPayload } from "@/lib/rentriFirPayloadFromStore";
import { NuovaFatturaDialog, type Riga } from "@/components/fatturazione/NuovaFatturaDialog";
import { PartenzaXfirPanel } from "@/components/rentri/PartenzaXfirPanel";
import { RicercaConducenteTarga } from "@/components/fir/RicercaConducenteTarga";
import { LuogoComuneFields } from "@/components/fir/LuogoComuneFields";
import { scegliAutorizzazione } from "@/lib/autorizzazioneValida";
import { OPERAZIONI_DESTINAZIONE, normalizzaCodiceOperazione } from "@/data/operazioniDestinazione";
import { dataOggiLocale, oraAdessoLocale } from "@/lib/firFieldValues";

// ── Neon color map per section ──────────────────────────────
const SECTION_NEON: Record<string, { border: string; text: string; glow: string; bg: string }> = {
  "1. Produttore":        { border: "border-neon-cyan/40",    text: "text-neon-cyan",    glow: "shadow-[0_0_12px_hsl(187_92%_43%/0.3)]",  bg: "bg-neon-cyan/5" },
  "Detentore":            { border: "border-blue-500/40",     text: "text-blue-400",     glow: "shadow-[0_0_12px_rgba(59,130,246,0.3)]",   bg: "bg-blue-500/5" },
  "Cantiere":             { border: "border-blue-500/40",     text: "text-blue-400",     glow: "shadow-[0_0_12px_rgba(59,130,246,0.3)]",   bg: "bg-blue-500/5" },
  "3. Destinatario":      { border: "border-neon-green/40",   text: "text-neon-green",   glow: "shadow-[0_0_12px_hsl(160_84%_40%/0.3)]",   bg: "bg-neon-green/5" },
  "4. Trasportatore":     { border: "border-pink-500/40",     text: "text-pink-400",     glow: "shadow-[0_0_12px_rgba(236,72,153,0.3)]",   bg: "bg-pink-500/5" },
  "5. Intermediario":     { border: "border-orange-500/40",   text: "text-orange-400",   glow: "shadow-[0_0_12px_rgba(249,115,22,0.3)]",   bg: "bg-orange-500/5" },
  "6. Caratteristiche":   { border: "border-primary/40",      text: "text-primary",      glow: "shadow-[0_0_12px_hsl(47_38%_58%/0.3)]",    bg: "bg-primary/5" },
  "Analisi":              { border: "border-primary/40",      text: "text-primary",      glow: "shadow-[0_0_12px_hsl(47_38%_58%/0.3)]",    bg: "bg-primary/5" },
  "7. Trasporto":         { border: "border-primary/40",      text: "text-primary",      glow: "shadow-[0_0_12px_hsl(47_38%_58%/0.3)]",    bg: "bg-primary/5" },
  "8-9. Conducente":      { border: "border-neon-purple/40",  text: "text-neon-purple",  glow: "shadow-[0_0_12px_hsl(270_76%_60%/0.3)]",   bg: "bg-neon-purple/5" },
  "12. Accettazione":     { border: "border-red-500/40",      text: "text-red-400",      glow: "shadow-[0_0_12px_rgba(239,68,68,0.3)]",    bg: "bg-red-500/5" },
};

function getSectionNeon(title: string) {
  for (const key of Object.keys(SECTION_NEON)) {
    if (title.startsWith(key)) return SECTION_NEON[key];
  }
  return { border: "border-primary/20", text: "text-primary", glow: "shadow-[0_0_8px_hsl(47_38%_58%/0.2)]", bg: "bg-primary/5" };
}

function Section({ title, defaultOpen = false, alwaysOpen = false, onClear, children }: { title: string; defaultOpen?: boolean; alwaysOpen?: boolean; onClear?: () => void; children: React.ReactNode }) {
  const [aperta, setOpen] = useState(defaultOpen);
  // Le sezioni essenziali restano sempre aperte: niente clic per vederle.
  const open = alwaysOpen || aperta;
  const neon = getSectionNeon(title);
  return (
    <div className={`rounded-2xl glass-card ${neon.border} border ${neon.bg} overflow-hidden transition-shadow ${open ? neon.glow : ""}`}>
      <div className="w-full flex items-center justify-between p-4 text-left">
        <button onClick={() => { if (!alwaysOpen) setOpen(!open); }} className={`flex-1 flex items-center gap-2 text-left ${alwaysOpen ? "cursor-default" : ""}`}>
          <span className={`text-xs font-mono uppercase tracking-wider ${neon.text} flex items-center gap-2`}>
            <span className={`w-2 h-2 rounded-full ${open ? "animate-pulse" : "opacity-50"}`} style={{ backgroundColor: "currentColor" }} />
            {title}
          </span>
        </button>
        <div className="flex items-center gap-2">
          {onClear && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (confirm(`Cancellare tutti i campi della sezione "${title}"?`)) onClear();
              }}
              title="Pulisci sezione"
              className="p-1.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-300 hover:bg-red-500/20 hover:text-red-200 transition-colors"
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
          )}
          {!alwaysOpen && <button onClick={() => setOpen(!open)} type="button" className="p-1">
            {open ? <ChevronDown className={`h-4 w-4 ${neon.text} opacity-60`} /> : <ChevronRight className={`h-4 w-4 ${neon.text} opacity-60`} />}
          </button>}
        </div>
      </div>
      {open && <div className="px-4 pb-4 space-y-3">{children}</div>}
    </div>
  );
}

/**
 * Impedisce al browser di cambiare date, ore e numeri con la rotellina.
 * Il campo NON perde il focus: sfocare una data parzialmente digitata la
 * farebbe diventare vuota. Lo scorrimento viene trasferito al contenitore.
 */
function preserveValueOnWheel(e: React.WheelEvent<HTMLInputElement>) {
  e.preventDefault();
  e.stopPropagation();

  let parent = e.currentTarget.parentElement;
  while (parent) {
    const style = window.getComputedStyle(parent);
    const canScroll = /(auto|scroll)/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight;
    if (canScroll) {
      parent.scrollTop += e.deltaY;
      return;
    }
    parent = parent.parentElement;
  }
  window.scrollBy({ top: e.deltaY, behavior: "auto" });
}

function Field({ label, value, onChange, placeholder, type = "text", validate, rentriError }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; validate?: (v: string) => string | null; rentriError?: string | null }) {
  const error = rentriError || (validate ? validate(value) : autoValidateByLabel(label, value)) || null;
  return (
    <div>
      <label className={`text-[10px] font-mono uppercase tracking-wider mb-1 block ${error ? "text-red-300" : "text-white/80"}`}>{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onWheel={preserveValueOnWheel}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        className={`w-full rounded-lg px-3 py-2 text-white text-sm placeholder:text-white/40 focus:outline-none focus:ring-1 transition-all ${
          error
            ? "bg-red-500/15 border border-red-500 focus:ring-red-400 focus:border-red-400 focus:shadow-[0_0_10px_rgba(239,68,68,0.45)]"
            : "bg-sky-400/10 border border-sky-400/40 focus:ring-sky-300 focus:border-sky-300/60 focus:bg-sky-400/15 focus:shadow-[0_0_10px_rgba(56,189,248,0.35)]"
        }`}
      />
      {error && <p className="mt-1 text-[10px] text-red-300 font-medium">⚠ {error}</p>}
    </div>
  );
}


/**
 * Destinazione del rifiuto: una sola scelta tra i codici ufficiali R1–R13 / D1–D15.
 * Un valore scritto in passato in modo diverso (es. «R 13») viene riconosciuto;
 * se non è un codice valido resta visibile, segnalato, finché non si sceglie quello giusto.
 */
function DestinazioneField({ value, onChange, rentriError }: { value: string; onChange: (v: string) => void; rentriError?: string | null }) {
  const codice = normalizzaCodiceOperazione(value);
  const nonValido = value.trim() !== "" && !codice;
  const error = rentriError || (nonValido ? "Codice di destinazione non valido: scegli dall'elenco." : null);
  return (
    <div>
      <label className={`text-[10px] font-mono uppercase tracking-wider mb-1 block ${error ? "text-red-300" : "text-white/80"}`}>Destinazione del rifiuto</label>
      <select
        value={codice || value}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 ${
          error ? "bg-red-500/15 border border-red-500 focus:ring-red-400" : "bg-sky-400/10 border border-sky-400/40 focus:ring-sky-300"
        }`}
      >
        <option value="">— Scegli recupero (R) o smaltimento (D) —</option>
        {nonValido && <option value={value}>{value} (da correggere)</option>}
        <optgroup label="Recupero">
          {OPERAZIONI_DESTINAZIONE.filter((o) => o.codice.startsWith("R")).map((o) => (
            <option key={o.codice} value={o.codice}>{o.codice} — {o.descrizione}</option>
          ))}
        </optgroup>
        <optgroup label="Smaltimento">
          {OPERAZIONI_DESTINAZIONE.filter((o) => o.codice.startsWith("D")).map((o) => (
            <option key={o.codice} value={o.codice}>{o.codice} — {o.descrizione}</option>
          ))}
        </optgroup>
      </select>
      {error && <p className="mt-1 text-[10px] text-red-300 font-medium">⚠ {error}</p>}
    </div>
  );
}

/**
 * Tipo di autorizzazione: va scelto tra le 9 voci ufficiali, perché il RENTRI
 * rifiuta qualsiasi altra dicitura. Un eventuale valore già presente (per es.
 * importato dall'anagrafica) resta selezionato e visibile finché non si sceglie
 * la voce corretta.
 */
function TipoAutField({ label, value, onChange, rentriError }: { label: string; value: string; onChange: (v: string) => void; rentriError?: string | null }) {
  const ufficiale = TIPI_AUTORIZZAZIONE_UFFICIALI.some((t) => t.testo === value);
  const mancante = value.trim() !== "" && !ufficiale;
  const error = rentriError || (mancante ? "Il RENTRI non accetta questa dicitura: scegli una delle voci ufficiali." : null);
  return (
    <div>
      <label className={`text-[10px] font-mono uppercase tracking-wider mb-1 block ${error ? "text-red-300" : "text-white/80"}`}>{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={value}
        className={`w-full rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 ${
          error
            ? "bg-red-500/15 border border-red-500 focus:ring-red-400"
            : "bg-sky-400/10 border border-sky-400/40 focus:ring-sky-300"
        }`}
      >
        <option value="">— Seleziona il tipo di autorizzazione —</option>
        {mancante && <option value={value}>{value} (dicitura non ufficiale)</option>}
        {TIPI_AUTORIZZAZIONE_UFFICIALI.map((t) => (
          <option key={t.codice} value={t.testo} title={t.testo}>
            {t.breve}
          </option>
        ))}
      </select>
      {error && <p className="mt-1 text-[10px] text-red-300 font-medium">⚠ {error}</p>}
    </div>
  );
}

function TextArea({ label, value, onChange, placeholder, rows = 2 }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }) {
  return (
    <div>
      <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">{label}</label>
      <textarea value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={rows} className="w-full bg-sky-400/10 border border-sky-400/40 rounded-lg px-3 py-2 text-white text-sm placeholder:text-white/40 focus:outline-none focus:ring-1 focus:ring-sky-300 focus:border-sky-300/60 focus:bg-sky-400/15 focus:shadow-[0_0_10px_rgba(56,189,248,0.35)] transition-all resize-none" />
    </div>
  );
}


function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-primary" />
      <span className="text-xs text-white">{label}</span>
    </label>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-2 gap-3">{children}</div>;
}

function DestinatarioSelector({ onSelect }: { onSelect: (soggetto: Soggetto) => void }) {
  const [search, setSearch] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [dbResults, setDbResults] = useState<Soggetto[]>([]);
  const [autWarn, setAutWarn] = useState<string>("");
  const ref = useRef<HTMLDivElement>(null);


  const filtered = search.length >= 1
    ? DESTINATARI.filter(d => d.nome.toLowerCase().includes(search.toLowerCase()))
    : DESTINATARI;

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setDbResults([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from("anagrafica_aziende_mp")
        .select("id,ragione_sociale,indirizzo,citta,provincia,cap,codice_fiscale,partita_iva")
        .or(`ragione_sociale.ilike.%${q}%,codice_fiscale.ilike.%${q}%,partita_iva.ilike.%${q}%`)
        .order("ragione_sociale")
        .limit(25);
      if (cancelled) return;
      setDbResults(
        (data || []).map((r: any) => ({
          nome: r.ragione_sociale || "",
          indirizzo: [r.indirizzo, [r.cap, r.citta, r.provincia ? `(${r.provincia})` : ""].filter(Boolean).join(" ")]
            .filter(Boolean).join(" - "),
          cf: r.codice_fiscale || r.partita_iva || "",
          tipo: "IMPIANTO",
        })) as Soggetto[]
      );
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [search]);

  const staticNames = new Set(filtered.map(d => d.nome.toLowerCase()));
  const extraResults = dbResults.filter(d => !staticNames.has(d.nome.toLowerCase()));

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setIsOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const selectDestinatario = async (soggetto: Soggetto) => {
    const identifier = (soggetto.piva || soggetto.cf || "").trim();
    setAutWarn("");
    if (!identifier) {
      onSelect(soggetto);
      setSearch(soggetto.nome);
      setIsOpen(false);
      setAutWarn(`${soggetto.nome}: nessun CF/P.IVA in anagrafica, numero e data autorizzazione vanno inseriti a mano.`);
      return;
    }

    const { data: aziende } = await supabase
      .from("anagrafica_aziende_mp")
      .select("id")
      .or(`codice_fiscale.eq.${identifier},partita_iva.eq.${identifier}`)
      .limit(200);
    const ids = (aziende || []).map((azienda: any) => azienda.id).filter(Boolean);
    let enriched = soggetto;
    let autorizzazione: any = null;

    if (ids.length > 0) {
      const { data: autorizzazioni } = await supabase
        .from("cliente_autorizzazioni")
        .select("numero_autorizzazione,tipo,ente_rilascio,data_inizio,data_scadenza")
        .in("cliente_id", ids)
        .limit(200);
      const righe = (autorizzazioni || []).filter((a: any) => a.numero_autorizzazione);
      // Prima proposta: l'autorizzazione in corso di validità, non una scaduta
      autorizzazione = scegliAutorizzazione(righe, (a: any) => a.tipo === "DESTINATARIO");
      if (autorizzazione) {
        enriched = {
          ...soggetto,
          autorizzazione: autorizzazione.numero_autorizzazione || "",
          tipoAut: autorizzazione.ente_rilascio || soggetto.tipoAut || "",
          dataAut: autorizzazione.data_inizio || autorizzazione.data_scadenza || "",
        };
      }
    }

    onSelect(enriched);
    setSearch(soggetto.nome);
    setIsOpen(false);
    if (!autorizzazione) {
      setAutWarn(
        ids.length === 0
          ? `${soggetto.nome}: azienda non presente nell'anagrafica importata — numero e data autorizzazione vanno inseriti a mano.`
          : `${soggetto.nome}: in anagrafica non risulta alcun numero di autorizzazione — inseriscilo a mano nei campi qui sotto.`,
      );
    }
  };


  return (
    <div ref={ref} className="relative">
      <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">🔍 Seleziona Destinatario / Impianto</label>
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-neon-green/60" />
        <input type="text" value={search} onChange={(e) => { setSearch(e.target.value); setIsOpen(true); }} onFocus={() => setIsOpen(true)} placeholder="Cerca impianti e anagrafica (nome, P.IVA, CF)..." className="w-full bg-background/80 border-2 border-neon-green/30 rounded-lg pl-9 pr-3 py-2.5 text-white text-sm placeholder:text-white/30 focus:outline-none focus:ring-2 focus:ring-neon-green/50 focus:border-neon-green/60 transition-all" />
      </div>
      {isOpen && (filtered.length > 0 || extraResults.length > 0) && (
        <div className="absolute z-[100] w-full mt-1 max-h-60 overflow-y-auto bg-[#0a0e1a] border-2 border-neon-green/30 rounded-xl shadow-[0_0_30px_rgba(34,197,94,0.15)]">
          {filtered.map((d, i) => (
            <button key={`s-${i}`} onClick={() => void selectDestinatario(d)} className="w-full text-left px-3 py-2.5 hover:bg-neon-green/15 transition-colors border-b border-white/5">
              <span className="text-xs text-white font-medium block">
                {d.nome}
                {!d.autorizzazione && <span className="ml-1 text-[9px] text-amber-400">⚠ senza autorizzazione in elenco</span>}
              </span>
              {d.indirizzo && <span className="text-[10px] text-white/50 block">{d.indirizzo}</span>}
              {!d.indirizzo && !d.cf && <span className="text-[10px] text-yellow-500/70 block">⚠ Dati incompleti</span>}
            </button>
          ))}

          {extraResults.map((d, i) => (
            <button key={`db-${i}`} onClick={() => void selectDestinatario(d)} className="w-full text-left px-3 py-2.5 hover:bg-neon-green/15 transition-colors border-b border-white/5">
              <span className="text-xs text-white font-medium block">{d.nome} <span className="text-[9px] text-neon-green/70">· anagrafica</span></span>
              <span className="text-[10px] text-white/50 block">{[d.indirizzo, d.cf].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
        </div>
      )}
      {search.trim().length > 1 && (
        <button onClick={() => { onSelect({ nome: search.trim(), indirizzo: "", cf: "", tipo: "IMPIANTO" }); setIsOpen(false); }} className="w-full mt-1 text-left px-3 py-2 rounded-lg bg-primary/10 border border-primary/30 hover:bg-primary/20 transition-colors">
          <span className="text-xs text-primary font-medium">✏️ Usa "{search.trim()}" come nuovo impianto</span>
        </button>
      )}
      {autWarn && (
        <p className="mt-1 rounded-lg border border-amber-400/50 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
          ⚠ {autWarn}
        </p>
      )}
    </div>

  );
}


export interface ArrivoDestino {
  peso: string;
  data: string;
  ora: string;
  esito: "accettato" | "parziale" | "respinto";
  motivazione: string;
}

/**
 * Seconda trasmissione ufficiale al RENTRI: l'arrivo a destino.
 * Qui si raccolgono peso reale, data/ora ed esito; nulla viene inviato né
 * registrato finché non si conferma la firma del destinatario.
 */
function ArrivoDestinoPopup({
  onConfirm,
  onCancel,
  inviando,
}: {
  onConfirm: (arrivo: ArrivoDestino) => void;
  onCancel: () => void;
  inviando: boolean;
}) {
  const adesso = new Date();
  const [peso, setPeso] = useState("");
  const [data, setData] = useState(adesso.toISOString().slice(0, 10));
  const [ora, setOra] = useState(adesso.toTimeString().slice(0, 5));
  const [esito, setEsito] = useState<ArrivoDestino["esito"]>("accettato");
  const [motivazione, setMotivazione] = useState("");

  const conferma = () => {
    if (esito !== "respinto" && (!peso.trim() || Number(peso) <= 0)) {
      toast.error("Inserisci il peso reale rilevato a destino");
      return;
    }
    if (esito !== "accettato" && !motivazione.trim()) {
      toast.error("Indica la motivazione dell'accettazione parziale o del respingimento");
      return;
    }
    onConfirm({ peso: peso.trim(), data, ora, esito, motivazione: motivazione.trim() });
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="bg-card border border-primary/30 rounded-2xl p-6 max-w-sm w-full mx-4 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center gap-2 text-primary">
          <Scale className="h-5 w-5" />
          <h3 className="font-display text-lg tracking-wider">ARRIVO A DESTINO</h3>
        </div>
        <p className="text-sm text-white/70">
          Questo è il secondo invio ufficiale al RENTRI. Il formulario si chiude e le giacenze si aggiornano solo
          dopo la risposta positiva del RENTRI.
        </p>
        <div>
          <label className="text-[10px] font-mono uppercase tracking-wider text-white/70 mb-1 block">Peso reale (Kg)</label>
          <input
            type="number"
            value={peso}
            onChange={(e) => setPeso(e.target.value)}
            onWheel={preserveValueOnWheel}
            placeholder="Peso verificato alla pesa"
            className="w-full bg-secondary/50 border border-border rounded-lg px-4 py-3 text-foreground text-lg font-mono focus:outline-none focus:ring-2 focus:ring-primary"
            autoFocus
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-[10px] font-mono uppercase tracking-wider text-white/70 mb-1 block">Data arrivo</label>
            <input type="date" value={data} onChange={(e) => setData(e.target.value)} onWheel={preserveValueOnWheel} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
          <div>
            <label className="text-[10px] font-mono uppercase tracking-wider text-white/70 mb-1 block">Ora arrivo</label>
            <input type="time" value={ora} onChange={(e) => setOra(e.target.value)} onWheel={preserveValueOnWheel} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
        </div>
        <div>
          <label className="text-[10px] font-mono uppercase tracking-wider text-white/70 mb-1 block">Esito</label>
          <select value={esito} onChange={(e) => setEsito(e.target.value as ArrivoDestino["esito"])} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:ring-1 focus:ring-primary">
            <option value="accettato">Accettato totalmente</option>
            <option value="parziale">Accettato parzialmente</option>
            <option value="respinto">Respinto</option>
          </select>
        </div>
        {esito !== "accettato" && (
          <div>
            <label className="text-[10px] font-mono uppercase tracking-wider text-white/70 mb-1 block">Motivazione</label>
            <input value={motivazione} onChange={(e) => setMotivazione(e.target.value)} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-foreground text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={onCancel} disabled={inviando} className="flex-1 py-3 rounded-xl bg-secondary/50 border border-border text-white/60 font-display text-sm disabled:opacity-50">ANNULLA</button>
          <button onClick={conferma} disabled={inviando} className="flex-1 py-3 rounded-xl bg-destructive/80 text-destructive-foreground font-display text-sm tracking-wider disabled:opacity-50">
            {inviando ? "INVIO AL RENTRI..." : "FIRMA E INVIA ARRIVO"}
          </button>
        </div>
      </div>
    </div>
  );
}


// ── Main Component — NO PRESETS, all fields editable ──────────────────
const isTestFirNumberMN = (value?: string | null) => {
  if (!value) return false;
  return /^(test[\s-]?|skkzr)/i.test(value.trim());
};

interface MNFIRFormCompleteProps {
  tenantId?: string;
  mnContext?: string;
  firFormId?: string;
  draftData?: any | null;
  impiantoId?: string | null;
  registryMovementType?: "Carico" | "Scarico";
  /** Mostra il pulsante "Crea fattura": solo per i formulari compilati da ufficio/admin */
  enableFatturazione?: boolean;
  /** Modalità creazione manuale: mostra subito il modulo vuoto, senza elenco FIR assegnati. */
  creationMode?: boolean;
  /** App autisti: FIR digitale RENTRI obbligatorio; fatturazione gestita separatamente da enableFatturazione. */
  forceRentriDigital?: boolean;
  /** Apre un nuovo formulario già impostato come cartaceo (sezioni FIR cartacei). */
  initialFormato?: "cartaceo";
}

export function MNFIRFormComplete({ tenantId, mnContext, firFormId, draftData, impiantoId, registryMovementType, enableFatturazione = false, creationMode = false, forceRentriDigital = false, initialFormato }: MNFIRFormCompleteProps) {
  const { myForms, isLoadingMyForms, createFIR, submitFIR, silentSaveFIR, closeFIR } = useMNFIRForms(tenantId);
  const store = useMNFIRStore();
  const { user, profile } = useAuth();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<0 | 1 | 2>(0);
  const isStarted = !!store.editingFirId;
  const activeTenantId = tenantId || profile?.tenant_id;
  const activeMnContext = mnContext || profile?.mn_context;
  const [isSigning, setIsSigning] = useState(false);
  const signingRequestRef = useRef(false);
  const [showPesoPopup, setShowPesoPopup] = useState(false);
  const [inviandoArrivo, setInviandoArrivo] = useState(false);

  const firNumberFocusedRef = useRef(false);
  const [showControlloStrada, setShowControlloStrada] = useState(false);
  const [qrCodeData, setQrCodeData] = useState<string | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [officialEmissionAt, setOfficialEmissionAt] = useState<string | null>(null);
  const [isCheckingOfficialStatus, setIsCheckingOfficialStatus] = useState(false);
  // true quando il RENTRI conosce il formulario ma NON è firmato alla partenza
  // (stato "Inserimento…"): il destinatario non lo vede e resta correggibile.
  const [rentriNonFirmato, setRentriNonFirmato] = useState(false);
  const [rentriFieldErrors, setRentriFieldErrors] = useState<Record<string, string>>({});
  const [loadedFirFormId, setLoadedFirFormId] = useState<string | null>(draftData?.id ?? null);
  const autosaveRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autosaveFailuresRef = useRef(0);
  const autosaveWarnedRef = useRef(false);
  const creationSaveInFlight = useRef(false);
  const lastAutosavedAtRef = useRef<string | null>(null);
  const [fatturaFrom, setFatturaFrom] = useState<
    { tenantId: string; emittente: string; righe: Riga[]; clienteFallback?: any } | null
  >(null);

  const u = store.updateField;
  const d = store.data;

  // Data e ora di inizio trasporto proposte in automatico (richiesta ufficio 14/12/2026):
  // in una bozza di oggi, se sono vuote, il programma mette data e ora attuali.
  // Si possono sempre cambiare a mano; i formulari già inviati o di altri giorni non si toccano.
  useEffect(() => {
    // Formulario nuovo (stato ancora vuoto) o bozza: sì. Inviati/chiusi: mai.
    if (store.workflowStatus && store.workflowStatus !== "bozza") return;
    if (firFormId && loadedFirFormId !== firFormId) return;
    const dati = useMNFIRStore.getState().data;
    const oggi = dataOggiLocale();
    if (dati.dataEmissione && dati.dataEmissione !== oggi) return;
    if (!dati.oraDataInizioTrasporto) u("oraDataInizioTrasporto", oggi);
    if (!dati.oraInizioTrasporto) u("oraInizioTrasporto", oraAdessoLocale());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.editingFirId, store.workflowStatus, firFormId, loadedFirFormId, d.dataEmissione, !d.oraDataInizioTrasporto && !d.oraInizioTrasporto]);
  /** true solo se il destinatario del formulario è il nostro stesso impianto. */
  const destinatarioSiamoNoi = (() => {
    const cf = String(d.destinatarioCF || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!cf) return false;
    const issuer = String(getTenantConfig(resolveSocietaId(activeTenantId, activeMnContext))?.issuer || "")
      .replace(/[^A-Za-z0-9]/g, "")
      .toUpperCase();
    return Boolean(issuer) && cf === issuer;
  })();


  const updateFirField = (key: keyof FIRDataStore, value: any) => {
    store.updateField(key, value);
  };
  const mapRentriFieldErrors = (source: Record<string, string[]>): Record<string, string> => {
    const pathToStore: Record<string, string> = {
      "dati_partenza.rifiuto.codice_eer": "codiceEER",
      "dati_partenza.rifiuto.stato_fisico": "statoFisico",
      "dati_partenza.produttore.codice_fiscale": "produttoreCF",
      "dati_partenza.produttore.indirizzo": "produttoreUnitaLocale",
      "dati_partenza.produttore.indirizzo.citta.comune_id": "produttoreUnitaLocale",
      "dati_partenza.produttore.autorizzazione.numero": "produttoreNumeroAut",
      "dati_partenza.produttore.autorizzazione.tipo": "produttoreTipoAut",
      "dati_partenza.destinatario.codice_fiscale": "destinatarioCF",
      "dati_partenza.destinatario.indirizzo": "destinatarioUnitaLocale",
      "dati_partenza.destinatario.indirizzo.citta.comune_id": "destinatarioUnitaLocale",
      "dati_partenza.destinatario.attivita": "destinatarioCodiceOperazione",
      "dati_partenza.destinatario.autorizzazione.numero": "destinatarioNumeroAut",
      "dati_partenza.destinatario.autorizzazione.tipo": "destinatarioTipoAut",
      "dati_partenza.trasportatori[0].numero_iscrizione_albo": "trasportatoreNumeroAlbo",
    };
    return Object.fromEntries(Object.entries(source).flatMap(([path, messages]) => {
      const key = pathToStore[path];
      if (!key) return [];
      const message = messages.map((item) => item === "sys.required" ? "Campo richiesto dal RENTRI" : item === "sys.invalid" ? "Valore rifiutato dal RENTRI" : item).join("; ");
      return [[key, message]];
    }));
  };

  // ── Dark Lemon: vede e compila questo formulario (proposte, conferma umana) ──
  // Ogni campo del formulario viene registrato sul ponte: l'assistente legge i valori
  // attuali e può proporre la compilazione. Il numero FIR resta escluso: è ufficiale
  // e non può essere scritto dall'AI.
  useFormBridgeFields(
    () =>
      (Object.keys(mnInitialFIRData) as (keyof FIRDataStore)[])
        .filter((key) => key !== "selectedFirNumber")
        .map((key) => {
          const initial = mnInitialFIRData[key];
          const bridgeType: "text" | "checkbox" =
            typeof initial === "boolean" ? "checkbox" : "text";
          const label = FIR_FIELD_LABELS[key] || String(key);
          return {
            id: `fir_${String(key)}`,
            label,
            type: bridgeType,
            aliases: [String(key), label],
            getValue: () => {
              const current = useMNFIRStore.getState().data[key];
              if (typeof current === "boolean") return current ? "true" : "false";
              if (Array.isArray(current)) return current.join(", ");
              return current == null ? "" : String(current);
            },
            setValue: (next: string) => {
              const apply = useMNFIRStore.getState().updateField as (
                field: keyof FIRDataStore,
                value: unknown,
              ) => void;
              const current = useMNFIRStore.getState().data[key];
              if (typeof current === "boolean" || typeof initial === "boolean") {
                apply(key, ["true", "1", "si", "sì", "yes", "x"].includes(next.trim().toLowerCase()));
                return;
              }
              if (Array.isArray(initial)) {
                apply(key, next.split(/[,;]/).map((p) => p.trim()).filter(Boolean));
                return;
              }
              apply(key, next);
            },
          };
        }),
    [],
  );

  // Sezioni FIR cartacei: il nuovo formulario parte già come cartaceo.
  useEffect(() => {
    if (!creationMode && initialFormato === "cartaceo" && !forceRentriDigital && !useMNFIRStore.getState().editingFirId) u("formatoFir", "cartaceo");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFormato]);

  // App autisti: il formulario deve poter essere trasmesso a RENTRI.
  useEffect(() => {
    if (forceRentriDigital && d.formatoFir !== "digitale") u("formatoFir", "digitale");
  }, [forceRentriDigital, d.formatoFir]);

  // Recupero della conferma asincrona già presente nel log del bridge. È una
  // lettura: non altera il formulario né lo storico e impedisce che un FIR
  // ufficialmente emesso venga ancora mostrato come "da inviare".
  useEffect(() => {
    const numeroFir = String(d.selectedFirNumber ?? "").trim();
    const giaInviato = store.workflowStatus === "inviato";
    // Il controllo serve sia alle bozze (per scoprire un invio già confermato)
    // sia ai formulari già inviati che non hanno ancora il QR ufficiale in mano.
    if (!numeroFir || d.formatoFir === "cartaceo" || (!giaInviato && store.workflowStatus !== "bozza") || (giaInviato && qrCodeData)) {
      setIsCheckingOfficialStatus(false);
      return;
    }
    let active = true;
    setIsCheckingOfficialStatus(true);
    void (async () => {
      try {
        const societaId = resolveSocietaId(activeTenantId, activeMnContext);
        // Il registro tecnico può non essere leggibile dall'account autista.
        // Prima lo consultiamo; se non restituisce la conferma, interroghiamo
        // direttamente RENTRI in sola lettura usando il numero del formulario.
        const conferma = await findConfirmedFirEmission(numeroFir);
        // La verità è sempre lo stato letto dal RENTRI: un log tecnico di invio
        // (HTTP 202) NON significa che la partenza sia stata firmata.
        let numeroConfermato = "";
        let soloInserimento = false;
        const ricerca = await ricercaFir(societaId as any, numeroFir);
        const statoRentri = ricerca.success
          ? classifyRentriDeparture(ricerca.data, numeroFir)
          : "not_found";
        if (statoRentri !== "not_found") {
          soloInserimento = statoRentri === "draft";
          if (statoRentri === "departed" || statoRentri === "closed") numeroConfermato = numeroFir;
        } else if (!ricerca.success) {
          // Lettura RENTRI non disponibile: non cambiamo nulla.
          return;
        }
        if (!active) return;
        if (soloInserimento) {
          // Registrato sul RENTRI ma con firma di partenza da apporre dall'app
          // RENTRI: NON è più una bozza (non va reinviato), resta "inviato"
          // con l'avviso di firma mancante.
          setRentriNonFirmato(true);
          setOfficialEmissionAt(null);
          setQrCodeData(null);
          if (!giaInviato) useMNFIRStore.setState({ workflowStatus: "inviato" });
          return;
        }
        setRentriNonFirmato(false);
        if (!numeroConfermato) return;
        if (conferma?.created_at) setOfficialEmissionAt(conferma.created_at);
        const qr = await resolveFirQrDataUrl(numeroConfermato, societaId);
        if (!active) return;
        if (qr) setQrCodeData(qr);
        if (!giaInviato) useMNFIRStore.setState({ workflowStatus: "inviato" });
      } catch {
        // Nessun cambio di stato in caso di errore di lettura.
      } finally {
        if (active) setIsCheckingOfficialStatus(false);
      }
    })();
    return () => { active = false; };
  }, [d.selectedFirNumber, d.formatoFir, store.workflowStatus, qrCodeData, activeTenantId, activeMnContext]);




  const hasInitializedCreationMode = useRef(false);
  useEffect(() => {
    if (!creationMode || firFormId || draftData?.id || hasInitializedCreationMode.current) return;
    hasInitializedCreationMode.current = true;
    initializeMNFIRCreation(initialFormato, forceRentriDigital);
  }, [creationMode, firFormId, draftData?.id, initialFormato, forceRentriDigital]);

  // ── Crea fattura direttamente dal formulario ──────────────────────
  const cfKey = (v?: string) => (v || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();

  const apriCreaFattura = async () => {
    const multyCf = cfKey(COMPANY_PRESETS.multy.codice_fiscale);
    const niyolCf = cfKey(COMPANY_PRESETS.niyol.codice_fiscale);
    const prod = { cf: cfKey(d.produttoreCF), nome: d.produttoreDenominazione, ind: d.produttoreUnitaLocale };
    const dest = { cf: cfKey(d.destinatarioCF), nome: d.destinatarioDenominazione, ind: d.destinatarioUnitaLocale };
    const trasCf = cfKey(d.trasportatoreCF);

    // Chi emette la fattura: la società (Multyproget o Niyol) presente sul formulario.
    let emittente: "multy" | "niyol" | null = null;
    if ([prod.cf, dest.cf, trasCf].includes(niyolCf)) emittente = "niyol";
    if ([prod.cf, dest.cf, trasCf].includes(multyCf)) emittente = "multy";
    // Se entrambe sono presenti, emette chi fa il servizio principale (destinatario, poi trasportatore).
    if (dest.cf === niyolCf || (trasCf === niyolCf && dest.cf !== multyCf && prod.cf !== multyCf)) emittente = "niyol";
    if (dest.cf === multyCf) emittente = "multy";
    if (!emittente) emittente = activeTenantId === NIYOL_TENANT_ID_CONST ? "niyol" : "multy";

    const emittenteCf = emittente === "niyol" ? niyolCf : multyCf;
    const tenantIdFattura = emittente === "niyol" ? NIYOL_TENANT_ID_CONST : MULTY_TENANT_ID_CONST;

    // Cliente = la controparte del formulario (mai la società emittente).
    const controparte = prod.cf && prod.cf !== emittenteCf ? prod : dest.cf !== emittenteCf ? dest : prod;

    let clienteFallback: any = undefined;
    if (controparte.cf) {
      const { data } = await supabase
        .from("anagrafica_aziende_mp" as any)
        .select("id,ragione_sociale,partita_iva,codice_fiscale,indirizzo,citta,cap,provincia,codice_destinatario")
        .or(`codice_fiscale.eq.${controparte.cf},partita_iva.eq.${controparte.cf}`)
        .limit(1)
        .maybeSingle();
      if (data) clienteFallback = data;
    }
    if (!clienteFallback && controparte.nome) {
      clienteFallback = {
        ragione_sociale: controparte.nome,
        partita_iva: controparte.cf || null,
        codice_fiscale: controparte.cf || null,
        indirizzo: controparte.ind || null,
      };
    }

    const cer = d.codiceEER || "";
    const numeroFir = d.selectedFirNumber || "";
    // Solo kg confermati a destino (peso ricevuto): mai il peso di partenza
    const qta = Number(String(d.pesoRicevuto || "").replace(",", ".")) || 0;

    const riga: Riga = {
      descrizione: `Smaltimento CER ${cer} - FIR ${numeroFir}`.trim(),
      cer,
      fir_form_id: store.editingFirId || null,
      numero_fir: numeroFir,
      quantita: qta,
      unita_misura: d.unitaMisura || "kg",
      prezzo_unitario: 0,
      aliquota_iva: 22,
      reverse_charge: false,
      tipo_riga: "servizio",
    };

    setFatturaFrom({ tenantId: tenantIdFattura, emittente, righe: [riga], clienteFallback });
  };



  const clearFields = useCallback((keys: string[]) => {
    const cur: any = useMNFIRStore.getState().data;
    keys.forEach((k) => {
      const v = cur[k];
      let nv: any = "";
      if (Array.isArray(v)) nv = [];
      else if (typeof v === "boolean") nv = false;
      else if (typeof v === "number") nv = 0;
      (u as any)(k, nv);
    });
  }, [u]);

  useEffect(() => {
    if (!draftData?.id) return;
    // Lo store è persistente: se questa stessa bozza era già aperta, contiene
    // i valori più recenti digitati dall'utente. Non sovrascriverli con la
    // copia DB quando la pagina viene rimontata o la sessione si rinnova.
    if (useMNFIRStore.getState().editingFirId === draftData.id) return;
    store.loadFromDatabase({
      ...draftData,
      form_data: draftData.form_data as Record<string, any> | null,
    });
    useMNFIRStore.setState({ editingFirId: draftData.id, workflowStatus: resolveWorkflowStatus(draftData.status, draftData.form_data) });
    if (isFalseSubmitted(draftData.status, draftData.form_data)) {
      toast.warning("Questo formulario non è mai partito verso il RENTRI: puoi correggerlo e reinviarlo.");
    }
    setLoadedFirFormId(draftData.id);
  }, [draftData?.id]);

  useEffect(() => {
    if (!firFormId) return;
    let active = true;
    setLoadedFirFormId(null);

    const loadSelectedFir = async () => {
      const { data, error } = await supabase
        .from("fir_forms")
        .select("*")
        .eq("id", firFormId)
        .eq("deleted_by_user", false)
        .maybeSingle();
      if (!active) return;
      if (error || !data) {
        toast.error(error?.message || "Formulario non trovato");
        return;
      }
      useMNFIRStore.getState().loadFromDatabase({
        ...data,
        form_data: data.form_data as Record<string, any> | null,
      });
      useMNFIRStore.setState({
        editingFirId: data.id,
        workflowStatus: resolveWorkflowStatus(data.status, data.form_data),
      });
      if (isFalseSubmitted(data.status, data.form_data)) {
        toast.warning("Questo formulario non è mai partito verso il RENTRI: puoi correggerlo e reinviarlo.");
      }
      setLoadedFirFormId(data.id);
    };

    void loadSelectedFir();
    return () => {
      active = false;
    };
  }, [firFormId]);

  // ── Driver app starts clean: assigned FIRs are opened only by explicit click ─────────────
  const hasAutoRestored = useRef(false);
  // Timestamp dell'ultimo salvataggio locale riuscito: serve a distinguere
  // l'eco dei nostri salvataggi dalle modifiche realmente fatte dall'ufficio.
  const lastLocalSaveAtRef = useRef<number>(0);
  useEffect(() => {
    if (firFormId || draftData?.id) return;
    // La pulizia automatica serve solo all'ingresso iniziale delle app autisti.
    // Nel gestionale Dev Multy il lavoro in corso deve restare fissato anche
    // dopo un rimontaggio della pagina o un cambio di scheda del browser.
    if (location.pathname.startsWith("/mn/admin") || location.pathname.startsWith("/admin")) return;
    if (!user?.id || hasAutoRestored.current) return;
    hasAutoRestored.current = true;
    if (store.editingFirId || store.data.selectedFirNumber || isTestFirNumberMN(store.data.selectedFirNumber)) {
      store.resetForm();
    }
  }, [user?.id, firFormId, draftData?.id, location.pathname]);

  // ── Autosave every 10 seconds ─────────────────────────
  const doAutosave = useCallback(async () => {
    if (!store.editingFirId || store.workflowStatus === 'chiuso') return;
    // Blocco modifiche dopo firma: una volta inviato/firmato il formulario non
    // riceve più salvataggi automatici (né dall'app né dall'ufficio).
    if (store.workflowStatus !== 'bozza') return;
    // Il numero FIR deve restare liberamente cancellabile e riscrivibile:
    // nessun salvataggio/rerender mentre il relativo input ha il focus.
    if (firNumberFocusedRef.current) return;
    if (firFormId && loadedFirFormId !== firFormId) return;
    const updatedAt = useMNFIRStore.getState().lastUpdatedAt;
    try {
      const dbFields = mapStoreToDatabaseFields(store.data);
      // Segnato PRIMA della scrittura: l'evento realtime può arrivare prima
      // della risposta HTTP e non deve mai essere scambiato per una modifica altrui.
      lastLocalSaveAtRef.current = Date.now();
      await silentSaveFIR.mutateAsync({ id: store.editingFirId, ...dbFields });
      lastAutosavedAtRef.current = updatedAt;
      lastLocalSaveAtRef.current = Date.now();
      autosaveFailuresRef.current = 0;
    } catch (error: any) {
      // Un fallimento isolato può dipendere da una micro-interruzione di rete:
      // si avvisa l'autista solo quando l'autosalvataggio non riesce due volte
      // di fila, così non perde dati credendoli salvati.
      autosaveFailuresRef.current += 1;
      if (autosaveFailuresRef.current >= 2 && !autosaveWarnedRef.current) {
        autosaveWarnedRef.current = true;
        toast.error("Salvataggio automatico non riuscito: controlla la connessione e premi Salva prima di chiudere.");
      }
    }
  }, [store.editingFirId, store.workflowStatus, store.data, silentSaveFIR, firFormId, loadedFirFormId]);

  // ── Ufficio → app in tempo reale: l'ufficio può compilare/modificare il formulario ──────
  // dell'autista mentre è in viaggio. Solo in stato bozza: dopo la firma è sola lettura.
  const diarioAutore = `${profile?.nome ?? ""} ${profile?.cognome ?? ""}`.trim() || user?.email || "app";
  useEffect(() => {
    if (!store.editingFirId || store.workflowStatus !== "bozza") return;
    // In ufficio è l'ufficio stesso a scrivere: ricaricare la riga dal database
    // cancellerebbe quello che l'operatore sta compilando (date autorizzazioni ecc.).
    // Il ricarico automatico serve solo nell'app dell'autista.
    if (location.pathname.startsWith("/mn/admin") || location.pathname.startsWith("/admin")) return;
    const id = store.editingFirId;
    const ch = supabase
      .channel(`fir-form-office-${id}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "fir_forms", filter: `id=eq.${id}` },
        (payload: any) => {
          const row = payload?.new;
          if (!row?.updated_at) return;
          // Eco del nostro stesso autosalvataggio: nessuna azione.
          if (Date.now() - lastLocalSaveAtRef.current < 6000) return;
          void (async () => {
            const { data, error } = await supabase.from("fir_forms").select("*").eq("id", id).maybeSingle();
            if (error || !data) return;
            const cur = useMNFIRStore.getState();
            if (cur.editingFirId !== id || cur.workflowStatus !== "bozza") return;
            const fd = (data.form_data ?? {}) as Record<string, any>;
            // Diario: chi ha modificato e quando, così l'autista vede la storia.
            const diario = Array.isArray(fd.diario) ? [...fd.diario] : [];
            diario.push({ autore: "ufficio", azione: "formulario modificato dall'ufficio", ora: data.updated_at });
            const merged = { ...fd, diario };
            store.loadFromDatabase({ ...data, form_data: merged } as any);
            useMNFIRStore.setState({
              workflowStatus: resolveWorkflowStatus(data.status, merged),
            });
            toast.info("Formulario aggiornato dall'ufficio");
          })();
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.editingFirId, store.workflowStatus]);


  const createAndAutosaveManualDraft = useCallback(async (): Promise<string | null> => {
    const current = useMNFIRStore.getState();
    const numeroFir = current.data.selectedFirNumber.trim().toUpperCase();
    if (current.editingFirId) return current.editingFirId;
    if (!creationMode || !numeroFir || !user?.id || !activeTenantId || creationSaveInFlight.current) return null;

    creationSaveInFlight.current = true;
    try {
      const { data: draftId, error } = await supabase.rpc("create_manual_fir_draft_for_tenant" as any, {
        p_user_id: user.id,
        p_tenant_id: activeTenantId,
        p_numero_fir: numeroFir,
      });
      if (error) throw error;
      if (!draftId) throw new Error("Impossibile creare la bozza manuale");

      useMNFIRStore.setState({ editingFirId: String(draftId), workflowStatus: "bozza" });
      const dbFields = mapStoreToDatabaseFields(useMNFIRStore.getState().data);
      await silentSaveFIR.mutateAsync({ id: String(draftId), ...dbFields });
      setLoadedFirFormId(String(draftId));
      lastAutosavedAtRef.current = useMNFIRStore.getState().lastUpdatedAt;
      return String(draftId);
    } catch (error: any) {
      toast.error("Autosalvataggio non riuscito: " + (error?.message || String(error)));
      return null;
    } finally {
      creationSaveInFlight.current = false;
    }
  }, [activeTenantId, creationMode, silentSaveFIR, user?.id]);

  useEffect(() => {
    if (store.editingFirId && store.workflowStatus !== 'chiuso') {
      autosaveRef.current = setInterval(doAutosave, 10000);
    }
    return () => { if (autosaveRef.current) clearInterval(autosaveRef.current); };
  }, [store.editingFirId, store.workflowStatus, doAutosave]);

  // Salva l'ultima modifica dopo una breve pausa di digitazione. In modalità
  // creazione la prima modifica, dopo l'inserimento manuale del numero FIR,
  // crea la bozza persistente e poi la aggiorna.
  useEffect(() => {
    if (store.workflowStatus === "chiuso" || store.lastUpdatedBy !== "user") return;
    if (!store.lastUpdatedAt || lastAutosavedAtRef.current === store.lastUpdatedAt) return;
    const timer = window.setTimeout(() => {
      if (firNumberFocusedRef.current) return;
      if (useMNFIRStore.getState().editingFirId) { void doAutosave(); return; }
      // Non creare la bozza mentre l'utente sta ancora digitando il numero FIR.
      void createAndAutosaveManualDraft();
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [store.data, store.lastUpdatedAt, store.lastUpdatedBy, store.workflowStatus, doAutosave, createAndAutosaveManualDraft]);

  // ── Autofill Multyproget company data when tenant is Multy ─────────
  useEffect(() => {
    if (!store.editingFirId) return;
    if (activeTenantId !== MULTY_TENANT_ID_CONST) return;
    const preset = COMPANY_PRESETS.multy;
    const updates: Partial<typeof store.data> = {};
    // If Multy is not yet assigned to any role, prefill as PRODUTTORE by default
    // (most common case in DevMulty workspace: outbound trip from Multy plant).
    if (!store.data.produttoreDenominazione.trim() && !store.data.destinatarioDenominazione.trim()) {
      updates.produttoreDenominazione = preset.ragione_sociale;
      updates.produttoreCF = preset.codice_fiscale;
      updates.produttoreUnitaLocale = preset.indirizzo;
    } else if (
      store.data.produttoreDenominazione.trim() === preset.ragione_sociale &&
      !store.data.produttoreCF.trim()
    ) {
      updates.produttoreCF = preset.codice_fiscale;
      updates.produttoreUnitaLocale = updates.produttoreUnitaLocale || (store.data.produttoreUnitaLocale || preset.indirizzo);
    } else if (
      store.data.destinatarioDenominazione.trim() === preset.ragione_sociale &&
      !store.data.destinatarioCF.trim()
    ) {
      updates.destinatarioCF = preset.codice_fiscale;
      updates.destinatarioUnitaLocale = store.data.destinatarioUnitaLocale || preset.indirizzo;
    }
    if (Object.keys(updates).length > 0) store.updateMultipleFields(updates);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.editingFirId, activeTenantId]);

  // ── Salva BOZZA / DEFINITIVO from DevFirWorkspace toolbar ──────────
  useEffect(() => {
    const saveDraft = async () => {
      if (!store.editingFirId) return;
      try {
        const dbFields = mapStoreToDatabaseFields(store.data);
        await silentSaveFIR.mutateAsync({ id: store.editingFirId, ...dbFields });
        toast.success("💾 Bozza salvata (nessun movimento di giacenza)");
        window.dispatchEvent(new CustomEvent("dev-fir-saved", { detail: { firId: store.editingFirId } }));
      } catch (e: any) {
        toast.error("Errore salvataggio bozza: " + (e?.message || String(e)));
      }
    };
    const saveFinal = async () => {
      if (!store.editingFirId) return;
      try {
        const dbFields = mapStoreToDatabaseFields(store.data);
        await silentSaveFIR.mutateAsync({ id: store.editingFirId, ...dbFields, status: "completato", completed_at: new Date().toISOString() } as any);
        useMNFIRStore.setState({ workflowStatus: 'chiuso' });
        const result = await syncFirFinalToRegistryAndInventory({
          firId: store.editingFirId,
          impiantoId: impiantoId || null,
          registryMovementType: registryMovementType || "Carico",
          effettivo: false,
        });
        if (result.warning) throw new Error(result.warning);
        toast.success("FIR salvato come incompleto: registro e giacenze attendono la firma del destinatario");
        window.dispatchEvent(new CustomEvent("dev-fir-saved", { detail: { firId: store.editingFirId } }));
      } catch (e: any) {
        toast.error("Errore salvataggio definitivo: " + (e?.message || String(e)));
      }
    };
    const draftHandler = () => { void saveDraft(); };
    const finalHandler = () => { void saveFinal(); };
    window.addEventListener("dev-fir-save-draft", draftHandler);
    window.addEventListener("dev-fir-save-final", finalHandler);
    return () => {
      window.removeEventListener("dev-fir-save-draft", draftHandler);
      window.removeEventListener("dev-fir-save-final", finalHandler);
    };
  }, [store.editingFirId, store.data, silentSaveFIR, impiantoId, registryMovementType]);


  const ensureAndLoadDraft = async () => {
    if (!user?.id) throw new Error("Utente non autenticato");

    const { data: draftId, error: ensureErr } = tenantId
      ? await supabase.rpc("ensure_user_has_fir_draft_for_tenant" as any, { p_user_id: user.id, p_tenant_id: tenantId })
      : await supabase.rpc("ensure_user_has_fir_draft" as any, { p_user_id: user.id });
    if (ensureErr) throw ensureErr;
    if (!draftId) throw new Error("Nessuna bozza manuale trovata: crea il FIR inserendo prima il numero esatto");

    let draftQuery = supabase
      .from("fir_forms")
      .select("*")
      .eq("id", draftId)
      .eq("user_id", user.id)
      .eq("deleted_by_user", false);
    if (tenantId) draftQuery = draftQuery.eq("tenant_id", tenantId);
    const { data: draft, error: draftErr } = await draftQuery.maybeSingle();

    if (draftErr) throw draftErr;
    if (!draft) throw new Error("Bozza FIR manuale non trovata");

    store.loadFromDatabase({
      ...draft,
      form_data: draft.form_data as Record<string, any> | null,
    });
    useMNFIRStore.setState({ editingFirId: draft.id, workflowStatus: 'bozza' });

    return draft.numero_fir;
  };

  const handleStart = async () => {
    try {
      const numero = await ensureAndLoadDraft();
      toast.success(`FIR ${numero || "assegnato"} inizializzato!`);
    } catch (error: any) {
      toast.error(error?.message || "Errore nell'apertura del FIR");
    }
  };

  const handleSaveDraft = async () => {
    try {
      const dbFields = mapStoreToDatabaseFields(store.data);
      let savedId = store.editingFirId;
      if (!savedId && creationMode) {
        savedId = await createAndAutosaveManualDraft();
        if (!savedId) throw new Error("Inserisci prima il numero FIR manuale");
      }
      if (savedId) {
        await silentSaveFIR.mutateAsync({ id: savedId, ...dbFields });
      } else {
        const created: any = await createFIR.mutateAsync(dbFields);
        savedId = created?.id || null;
      }
      toast.success("Bozza salvata senza modificare registro o giacenze.");
      // Le aziende e le sedi scritte a mano finiscono subito in anagrafica:
      // non tocca registro, giacenze o dati storici.
      try {
        const esito = await registraAnagraficheFormulario(store.data as any);
        const messaggio = descriviEsitoRegistrazione(esito);
        if (messaggio) toast.success(messaggio);
        if (esito.errori.length) toast.error(`Anagrafica: ${esito.errori.join(" · ")}`);
      } catch (e: any) {
        toast.error(`Anagrafica non aggiornata: ${e?.message || e}`);
      }
      return true;

    } catch (error: any) {
      toast.error(error?.message || "Errore nel salvataggio");
      return false;
    }
  };

  const [operazioniAperte, setOperazioniAperte] = useState(false);
  const handleSaveAndPrintCartaceo = async () => {
    const saved = await handleSaveDraft();
    if (!saved) return;
    await handlePrintFormulario(false);
  };

  // Rimosso il caricamento manuale nel sistema: una bozza non deve mai creare
  // movimenti di registro né toccare le giacenze.



  const handleNewFIR = async () => {
    if (store.editingFirId && store.workflowStatus !== 'chiuso') {
      try {
        const dbFields = mapStoreToDatabaseFields(store.data);
        await silentSaveFIR.mutateAsync({ id: store.editingFirId, ...dbFields });
      } catch { /* silent */ }
    }

    store.resetForm();

    try {
      const numero = await ensureAndLoadDraft();
      toast.success(`Nuovo FIR ${numero || "assegnato"} inizializzato!`);
    } catch (error: any) {
      toast.error(error?.message || "Errore nell'apertura del nuovo FIR");
    }
  };

  const handleOpenAssignedFir = (form: any) => {
    store.loadFromDatabase({
      ...form,
      form_data: form.form_data as Record<string, any> | null,
    });
    const mappedStatus = resolveWorkflowStatus(form.status, form.form_data);
    useMNFIRStore.setState({ editingFirId: form.id, workflowStatus: mappedStatus });
    if (isFalseSubmitted(form.status, form.form_data)) {
      toast.warning("Questo formulario non è mai partito verso il RENTRI: puoi correggerlo e reinviarlo.");
    }
    if (!form.trasportatore_targa_automezzo && profile?.targa_automezzo) {
      store.updateField("targaAutomezzo", profile.targa_automezzo.trim());
    }
    if (!form.trasportatore_targa_rimorchio && (profile as any)?.targa_rimorchio) {
      store.updateField("targaRimorchio", String((profile as any).targa_rimorchio).trim());
    }
    if (!form.trasportatore_conducente && profile?.nome) {
      store.updateField("conducenteNomeCognome", profile.nome.trim());
    }
    toast.success(`FIR ${form.numero_fir || "senza numero"} aperto`);
  };

  const handleResetForm = () => {
    if (!window.confirm("Sei sicuro di voler svuotare il formulario?\n\nTutti i campi verranno azzerati ma resterai sul formulario da compilare.")) return;
    const current = useMNFIRStore.getState();
    // Svuota SOLO i campi, mantenendo il FIR aperto (numero, id, stato)
    useMNFIRStore.setState({
      data: {
        ...mnInitialFIRData,
        dataEmissione: dataOggiLocale(),
        oraDataInizioTrasporto: dataOggiLocale(),
        oraInizioTrasporto: oraAdessoLocale(),
        selectedFirNumber: current.data.selectedFirNumber,
        numeroFir: (current.data as any).numeroFir ?? (mnInitialFIRData as any).numeroFir,
      } as typeof current.data,
      lastUpdatedBy: null,
      lastUpdatedAt: null,
      pendingFromAgent: false,
    });
    toast.info("🧹 Campi svuotati — formulario pronto da compilare");
  };


  const validateDeparture = (): string[] => {
    const errors: string[] = [];
    if (!d.targaAutomezzo.trim()) errors.push("Targa Automezzo");
    if (!d.codiceEER.trim()) errors.push("Codice EER");
    if (!d.produttoreDenominazione.trim()) errors.push("Produttore");
    if (!d.destinatarioDenominazione.trim()) errors.push("Destinatario");
    if (!String(d.trasportatoreDenominazione ?? "").trim()) errors.push("Trasportatore");
    if (!String(d.conducenteNomeCognome ?? "").trim()) errors.push("Conducente");
    if (!String(d.statoFisico ?? "").trim()) errors.push("Stato fisico");
    if (!String(d.unitaMisura ?? "").trim()) errors.push("Unità di misura");
    const quantita = Number(String(d.quantita ?? "").replace(",", "."));
    if (!String(d.quantita ?? "").trim() || !Number.isFinite(quantita) || quantita <= 0) {
      errors.push("Quantità (maggiore di zero)");
    }
    return errors;
  };

  const handleInviaFirma = async () => {
    if (signingRequestRef.current) {
      toast.info("Invio già in corso: attendi la risposta del RENTRI");
      return;
    }
    if (d.formatoFir === "cartaceo") {
      toast.error("Formulario impostato come CARTACEO: nessun invio a RENTRI. Usa la stampa per l'archiviazione.");
      return;
    }
    const missing = validateDeparture();
    if (missing.length > 0) {
      toast.error(`Campi obbligatori mancanti: ${missing.join(", ")}`);
      return;
    }
    signingRequestRef.current = true;
    setIsSigning(true);
    try {
      let activeFirId = useMNFIRStore.getState().editingFirId;
      if (!activeFirId && creationMode) activeFirId = await createAndAutosaveManualDraft();
      if (!activeFirId) throw new Error("Inserisci prima il numero FIR manuale");
      const dbFields = mapStoreToDatabaseFields(store.data);
      await silentSaveFIR.mutateAsync({ id: activeFirId, ...dbFields });
      const societaId = resolveSocietaId(activeTenantId, activeMnContext);
      // Il RENTRI accetta solo il payload strutturato (`dati_partenza`): i campi
      // "piatti" del formulario vengono convertiti qui.
      const cfgTenant = getTenantConfig(societaId);
      const cfProduttore = String(d.produttoreCF || "").replace(/\s/g, "").toUpperCase();
      const firmaComeProduttore =
        !!cfgTenant?.issuer && cfProduttore === String(cfgTenant.issuer).toUpperCase();
      const payloadRentri = await mapStoreToRentriFirPayload(societaId as any, store.data as any, {
        firmaComeProduttore,
      });
      const result = await inviaFirmaRentri({ societaId, payloadFir: payloadRentri });
      setRentriFieldErrors({});
      const officialNumeroFir = String(result.numero_fir || "").trim();
      const rentriFirId = String(result.firId || (result as any).uuid_fir || "").trim();
      if (!officialNumeroFir) throw new Error("Partenza non confermata dal RENTRI: manca il numero ufficiale del FIR");

      // La sola registrazione sul RENTRI NON è la partenza: la firma di
      // partenza avviene nel flusso xFIR. Solo il RENTRI può confermarla.
      const partenzaConfermata = (result as any).gia_partito === true;

      store.updateField("selectedFirNumber", officialNumeroFir);
      const qrFromFirma = await resolveFirQrDataUrl(officialNumeroFir, societaId);
      const fdPrev = (dbFields.form_data ?? {}) as Record<string, any>;
      const diarioPrev = Array.isArray(fdPrev.diario) ? fdPrev.diario : [];
      await silentSaveFIR.mutateAsync({
        id: activeFirId,
        numero_fir: officialNumeroFir,
        form_data: {
          ...fdPrev,
          diario: [...diarioPrev, {
            autore: diarioAutore,
            azione: partenzaConfermata
              ? "partenza confermata dal RENTRI"
              : "formulario registrato sul RENTRI: partenza ancora da firmare",
            ora: new Date().toISOString(),
          }],
          rentri_fir_id: rentriFirId || officialNumeroFir,
          rentri_retry_pending: false,
          rentri_retry_since: null,
          rentri_qr_pending: !qrFromFirma,
        },
        ...(partenzaConfermata
          ? { status: "inviato", submitted_at: new Date().toISOString() }
          : {}),
      });
      useMNFIRStore.setState({
        editingFirId: activeFirId,
        ...(partenzaConfermata ? { workflowStatus: "inviato" as const } : {}),
      });
      if (!partenzaConfermata) {
        toast.warning("Formulario registrato sul RENTRI. La partenza NON è ancora firmata: completa la firma di partenza.");
      }
      if (qrFromFirma && d.selectedFirNumber) {
        setQrCodeData(qrFromFirma);
        await supabase.from("fir_number_pool").update({ qr_code_data: qrFromFirma } as any).eq("fir_number", d.selectedFirNumber);
      }

      // Extract PDF directly from emissione response (backend now returns pdf_content)
      const pdfFromEmissione = (result as any).pdf_content || (result as any).pdfContent || (result as any).pdf_base64 || (result as any).pdfBase64;
      if (pdfFromEmissione) {
        console.log("[RENTRI] PDF received directly from emissione response!");
        const pdfSrc = toRentriPdfPreviewSrc(pdfFromEmissione);
        if (pdfSrc) setPdfBlobUrl(pdfSrc);
      }

      // Fallback: if no PDF/QR from emissione, try get-pdf proxy
      if (!pdfFromEmissione || !qrFromFirma) {
        const firIdForPdf = officialNumeroFir || d.selectedFirNumber;
        if (firIdForPdf) {
          try {
            console.log("[RENTRI] Fallback: fetching via get-pdf proxy for", firIdForPdf);
            const pdfResult = await getRentriPdf(societaId, firIdForPdf);
            if (!pdfFromEmissione) {
              const pdfSrc = toRentriPdfPreviewSrc(pdfResult.pdfBase64, (pdfResult as any).pdfUrl);
              if (pdfSrc) setPdfBlobUrl(pdfSrc);
            }
          } catch (e: any) {
            console.warn("[RENTRI] Fallback get-pdf failed:", e.message);
          }
        }
      }
      if (qrFromFirma) {
        toast.success(`📤 FIR ${officialNumeroFir} emesso dal RENTRI: QR ufficiale pronto`);
      } else {
        toast.error(`FIR ${officialNumeroFir} acquisito dal RENTRI, ma QR ufficiale non disponibile: viaggio bloccato`);
      }
      window.dispatchEvent(new CustomEvent("dev-fir-saved", { detail: { firId: activeFirId } }));
    } catch (error: any) {
      if (error instanceof RentriSubmissionError) {
        const mapped = mapRentriFieldErrors(error.fieldErrors);
        setRentriFieldErrors(mapped);
        if (Object.keys(mapped).length > 0) setActiveTab(0);
      }
      // Servizi RENTRI indisponibili: il FIR resta in bozza e finisce nella coda
      // "In attesa di reinvio" della Console RENTRI, per il rinvio in batch.
      if (isRentriConnectivityError(error?.message ?? "")) {
        try {
          const dbFields = mapStoreToDatabaseFields(store.data);
          await silentSaveFIR.mutateAsync({
            id: store.editingFirId,
            form_data: { ...dbFields.form_data, rentri_retry_pending: true, rentri_retry_since: new Date().toISOString(), rentri_retry_error: String(error?.message ?? "").slice(0, 300) },
          });
        } catch (queueError) {
          console.warn("[RENTRI] impossibile marcare la coda di reinvio", queueError);
        }
        toast.error("RENTRI non raggiungibile: il FIR resta in bozza ed è in coda di reinvio (Console RENTRI)");
      } else {
        useMNFIRStore.setState({ workflowStatus: "bozza" });
        toast.error(`Partenza NON inviata al RENTRI: ${error.message}. Il FIR resta in bozza e il viaggio non può iniziare.`);
      }
    } finally {
      signingRequestRef.current = false;
      setIsSigning(false);
    }
  };

  // La toolbar admin (DevFirWorkspace) invia l'evento: qui si esegue l'invio reale a RENTRI.
  const inviaRentriRef = useRef<() => void>(() => {});
  inviaRentriRef.current = () => { void handleInviaFirma(); };
  useEffect(() => {
    const handler = () => inviaRentriRef.current();
    window.addEventListener("dev-fir-send-rentri", handler);
    return () => window.removeEventListener("dev-fir-send-rentri", handler);
  }, []);

  const handleControlloPolizia = async () => {
    try {
      const societaId = resolveSocietaId(activeTenantId, activeMnContext);
      const firId = d.selectedFirNumber;
      if (firId) {
        try {
          toast.info("Recupero documenti RENTRI...");
          const pdfResult = await getRentriPdf(societaId, firId);
          console.log("[RENTRI] Controllo Polizia response:", { hasQr: Boolean(pdfResult.qrCode), hasPdf: Boolean(pdfResult.pdfBase64), hasPdfUrl: Boolean(pdfResult.pdfUrl) });

          const qrSrc = await resolveFirQrDataUrl(firId, societaId);
          if (qrSrc) setQrCodeData(qrSrc);

          const pdfSrc = toRentriPdfPreviewSrc(pdfResult.pdfBase64, pdfResult.pdfUrl);
          if (pdfSrc) {
            setPdfBlobUrl(pdfSrc);
            if (!qrSrc) toast.success("PDF RENTRI pronto! (QR Code non disponibile dal server)");
            else toast.success("Documenti RENTRI pronti!");
          }
        } catch (pdfErr: any) {
          console.warn("[RENTRI] get-pdf error:", pdfErr.message);
          toast.error("Errore recupero documenti: " + pdfErr.message);
        }
      }
      setShowControlloStrada(true);
    } catch (error: any) {
      toast.error("Errore caricamento dati: " + error.message);
    }
  };

  const printCliente = () => {
    try { return String(resolveSocietaId(activeTenantId, activeMnContext) || "multy"); } catch { return "multy"; }
  };

  const handleDownloadSummaryPdf = async () => {
    try {
      const numero = d.selectedFirNumber || "";
      const qr = qrCodeData || (numero ? await resolveFirQrDataUrl(numero, printCliente()) : null);
      if (numero && !qr) {
        toast.error("QR ufficiale RENTRI non disponibile: documento bloccato per evitare una copia incompleta");
        return;
      }
      const blob = await generateFIRSummaryPdf(store.data, { qrCodeBase64: qr || undefined, cliente: printCliente() });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Riepilogo_FIR_${d.selectedFirNumber || "bozza"}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("PDF riepilogo scaricato!");
    } catch (error: any) {
      toast.error("Errore generazione PDF: " + error.message);
    }
  };

  /** Documento di viaggio: riepilogo completo con QR ufficiale RENTRI, aperto in stampa. */
  const handlePrintDocumentoViaggio = async () => {
    try {
      const numero = d.selectedFirNumber || "";
      const qr = qrCodeData || (numero ? await resolveFirQrDataUrl(numero, printCliente()) : null);
      const blob = await generateFIRSummaryPdf(store.data, { qrCodeBase64: qr || undefined, cliente: printCliente() });
      const url = URL.createObjectURL(blob);
      const w = window.open(url, "_blank");
      if (!w) { toast.error("Consenti i popup per stampare il documento di viaggio"); return; }
      w.addEventListener("load", () => { try { w.print(); } catch { /* noop */ } });
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast.success("Documento di viaggio pronto per la stampa");
    } catch (error: any) {
      toast.error("Errore documento di viaggio: " + error.message);
    }
  };

  /**
   * Stampa del MODULO UFFICIALE (3 pagine ministeriali) con i dati compilati fino a
   * questo momento, numero FIR in alto/basso a destra, dicitura di vidimazione virtuale
   * e QR Code RENTRI.
   */
  const handlePrintFormulario = async (blank = false) => {
    try {
      const numero = d.selectedFirNumber || "";
      const dbFields = mapStoreToDatabaseFields(store.data) as any;
      const ok = await printOfficialFir({
        draft: { ...dbFields, id: store.editingFirId || undefined, numero_fir: numero },
        numeroFir: numero,
        cliente: printCliente(),
        blank,
        qrDataUrl: blank ? undefined : qrCodeData,
      });
      if (!ok) { toast.error("Consenti i popup per stampare il formulario"); return; }
      toast.success(blank ? "Modulo vuoto pronto per la stampa" : "Modulo ufficiale pronto per la stampa");
    } catch (error: any) {
      toast.error("Errore stampa: " + error.message);
    }
  };


  /**
   * Il formulario lo chiude il destinatario. Se il destinatario siamo noi
   * (impianto Multy/Niyol) apriamo la pesata e firmiamo. Se è un soggetto
   * terzo, l'autista non può firmare al suo posto: chiediamo al RENTRI, in
   * sola lettura, se la chiusura è già stata fatta e ne recuperiamo i dati.
   */
  const handleArrivato = () => {
    if (navigator.geolocation) navigator.geolocation.getCurrentPosition(() => {});
    if (!destinatarioSiamoNoi) { void handleVerificaChiusuraDestinatario(); return; }
    setShowPesoPopup(true);
  };

  /** Lettura RENTRI della chiusura fatta dal destinatario terzo. Nessun invio. */
  const handleVerificaChiusuraDestinatario = async () => {
    const numero = d.selectedFirNumber;
    if (!numero || !store.editingFirId) { toast.error("Numero formulario mancante"); return; }
    setInviandoArrivo(true);
    try {
      const societaId = resolveSocietaId(activeTenantId, activeMnContext);
      const chiusura = await leggiChiusuraDestinatario(societaId as any, numero);
      if (!chiusura.chiusa) {
        toast.info("Il destinatario non ha ancora firmato la ricezione sul RENTRI: il formulario resta in viaggio.");
        return;
      }
      const dbFields = mapStoreToDatabaseFields(store.data);
      const pesoReale = chiusura.esito === "respinto" ? "0" : String(chiusura.pesoKg ?? "");
      if (pesoReale) store.updateField("pesoRicevuto", pesoReale);
      await silentSaveFIR.mutateAsync({
        id: store.editingFirId,
        ...dbFields,
        form_data: {
          ...dbFields.form_data,
          peso_ricevuto: pesoReale,
          arrivo_data_ora: chiusura.dataOraArrivo,
          arrivo_esito: chiusura.esito,
          arrivo_motivazione: chiusura.motivazione,
          chiusura_letta_da_rentri: true,
        },
      });
      await closeFIR.mutateAsync(store.editingFirId);
      useMNFIRStore.setState({ workflowStatus: 'chiuso' });
      toast.success(
        chiusura.esito === "respinto"
          ? "Il destinatario ha respinto il carico: formulario chiuso sul RENTRI."
          : `Chiusura del destinatario letta dal RENTRI: ${pesoReale || "peso non indicato"} kg ${chiusura.esito === "parziale" ? "(accettazione parziale)" : "accettati"}.`,
      );
    } catch (error: any) {
      toast.error("Non è stato possibile leggere la chiusura dal RENTRI: " + (error?.message || String(error)));
    } finally {
      setInviandoArrivo(false);
    }
  };


  /**
   * Secondo invio ufficiale al RENTRI: arrivo a destino.
   * Se il RENTRI non accetta, il formulario resta in viaggio: niente chiusura,
   * niente registro, niente giacenze.
   */
  const handleConfirmClosure = async (arrivo: ArrivoDestino) => {
    if (!store.editingFirId) return;
    setInviandoArrivo(true);
    try {
      const pesoReale = arrivo.esito === "respinto" ? "0" : arrivo.peso;
      const dataOraArrivo = new Date(`${arrivo.data}T${arrivo.ora}:00`).toISOString();
      store.updateField("pesoRicevuto", pesoReale);
      const dbFields = mapStoreToDatabaseFields(store.data);
      await silentSaveFIR.mutateAsync({
        id: store.editingFirId,
        ...dbFields,
        form_data: {
          ...dbFields.form_data,
          peso_ricevuto: pesoReale,
          arrivo_data_ora: dataOraArrivo,
          arrivo_esito: arrivo.esito,
          arrivo_motivazione: arrivo.motivazione || null,
        },
      });

      const societaId = resolveSocietaId(activeTenantId, activeMnContext);
      const quantitaDichiarata = Number(String(d.quantita ?? "").replace(",", "."));
      const pesoNumerico = Number(pesoReale || "0");
      const quantitaRespinta =
        arrivo.esito === "respinto"
          ? Number.isFinite(quantitaDichiarata) ? quantitaDichiarata : 0
          : arrivo.esito === "parziale" && Number.isFinite(quantitaDichiarata)
            ? Math.max(0, quantitaDichiarata - pesoNumerico)
            : 0;
      await chiudiFirRentri({
        societaId,
        numero_fir: d.selectedFirNumber,
        peso_accettato: pesoNumerico,
        data_arrivo: dataOraArrivo,
        destinatario_denominazione: d.destinatarioDenominazione,
        destinatario_codice_fiscale: d.destinatarioCF,
        destinatario_indirizzo: d.destinatarioUnitaLocale,
        destinatario_tipo_aut: d.destinatarioTipoAut || "AIA",
        destinatario_numero_aut: d.destinatarioNumeroAut,
        unita_misura: d.unitaMisura,
        esito: arrivo.esito,
        quantita_respinta: quantitaRespinta,
        motivazione: arrivo.motivazione || null,
        operazione: d.destinatarioCodiceOperazione || null,
      });


      await closeFIR.mutateAsync(store.editingFirId);
      useMNFIRStore.setState({ workflowStatus: 'chiuso' });
      setShowPesoPopup(false);
      toast.success("🏁 Arrivo inviato al RENTRI e formulario chiuso");


      // ── AUTO EMAIL to impianto ──
      const emailDest = d.destinatarioEmail;
      if (emailDest) {
        try {
          const nomeConducente = d.conducenteNomeCognome || d.trasportatoreNomeAutista || profile?.nome || "Autista";
          const pdfBlob = await generateFIRSummaryPdf(store.data, { qrCodeBase64: qrCodeData || undefined });
          const arrayBuf = await pdfBlob.arrayBuffer();
          const base64 = btoa(String.fromCharCode(...new Uint8Array(arrayBuf)));
          
          await supabase.functions.invoke("send-global-email", {
            body: {
              to: emailDest,
              subject: `FIR ${d.selectedFirNumber || ""} - Formulario da ${nomeConducente}`,
              html: `<div style="font-family: Arial, sans-serif;"><p>Buongiorno,</p><p>in allegato il pdf del formulario scaricato da <strong>${nomeConducente}</strong>.</p><p style="margin-top: 24px; color: #666; font-size: 12px;">Email automatica — globalreco@zoli.live</p></div>`,
              firId: store.editingFirId,
              category: "automatica",
              attachments: [{
                content: base64,
                filename: `FIR_${d.selectedFirNumber || "riepilogo"}.pdf`,
                type: "application/pdf",
              }],
            },
          });
          toast.success("📧 Email con PDF inviata a " + d.destinatarioDenominazione);
        } catch (emailErr: any) {
          console.error("[AUTO-EMAIL] Errore invio:", emailErr);
          toast.error("Email non inviata: " + emailErr.message);
        }
      }
    } catch (error: any) {
      toast.error(
        `Arrivo NON registrato sul RENTRI: ${error.message}. Il formulario resta in viaggio e le giacenze non sono state toccate.`,
      );
    } finally {
      setInviandoArrivo(false);
    }
  };


  const handleDestinatarioSelect = (soggetto: Soggetto) => {
    u("destinatarioDenominazione", soggetto.nome);
    u("destinatarioUnitaLocale", soggetto.indirizzo);
    u("destinatarioCF", soggetto.cf);
    if (soggetto.email) u("destinatarioEmail", soggetto.email);
    u("destinatarioNumeroAut", soggetto.autorizzazione || "");
    u("destinatarioTipoAut", soggetto.tipoAut || "");
    u("destinatarioDataAut", soggetto.dataAut || "");
    // La destinazione resta R13 di default anche scegliendo il destinatario dalla rubrica:
    // si cambia solo dalla tendina «Destinazione del rifiuto» (richiesta ufficio 14/12/2026).
    if (!useMNFIRStore.getState().data.destinatarioCodiceOperazione) {
      store.updateMultipleFields({ destinatarioOperazione: "R", destinatarioCodiceOperazione: "R13" });
    }
  };

  const tabs = [{ label: "PRINCIPALE" }, { label: "TRASBORDO" }, { label: "INTERMODALE" }];

  return (
    <div className="px-4 py-4 space-y-4">
      {showPesoPopup && (
        <ArrivoDestinoPopup
          onConfirm={(arrivo) => void handleConfirmClosure(arrivo)}
          onCancel={() => setShowPesoPopup(false)}
          inviando={inviandoArrivo}
        />
      )}


      <div className="flex items-center justify-between gap-2">
        <h2 className="flex-1 text-center text-sm font-display uppercase tracking-widest text-primary">COMPILA FIR / FORMULARIO RENTRI</h2>
        <button
          type="button"
          onClick={() => {
            useZoliDarkLemonWidgetStore.getState().setSidePanel(true);
            toast.info("Dark Lemon vede questo formulario: chiedigli di compilarlo, poi controlli e confermi tu.");
          }}
          title="Apri Dark Lemon per farti aiutare a compilare questo formulario"
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-[10px] font-mono uppercase tracking-wider text-primary transition-colors hover:bg-primary/20"
        >
          <img src={zoliLemonIcon} alt="" className="h-4 w-4" />
          Compila con Dark Lemon
        </button>
      </div>

      {creationMode && (
        <div className="rounded-xl border border-primary/30 bg-card/60 p-3">
          <label className="mb-1 block text-[10px] font-mono uppercase tracking-wider text-muted-foreground">Numero FIR manuale</label>
          <input
            type="text"
            value={d.selectedFirNumber}
            onChange={(event) => u("selectedFirNumber", event.target.value.toUpperCase())}
            onFocus={() => { firNumberFocusedRef.current = true; }}
            onBlur={() => {
              firNumberFocusedRef.current = false;
              // Salva soltanto quando l'utente ha finito di cancellare/riscrivere.
              if (useMNFIRStore.getState().editingFirId) void doAutosave();
              else void createAndAutosaveManualDraft();
            }}
            placeholder="Es. FRVKM 001320 CM"
            className="h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-sm text-foreground"
          />
          <p className="mt-1 text-[10px] font-mono text-muted-foreground">
            {store.editingFirId ? "Autosalvataggio attivo" : "Inserisci il numero: le modifiche verranno salvate automaticamente"}
          </p>
        </div>
      )}

      <FirFormatoSelector
        value={forceRentriDigital ? "digitale" : d.formatoFir === "cartaceo" ? "cartaceo" : "digitale"}
        onChange={(value) => { if (!forceRentriDigital) u("formatoFir", value); }}
        disabled={forceRentriDigital || store.workflowStatus === "inviato" || store.workflowStatus === "chiuso"}
      />



      <div className="flex gap-1 bg-secondary/30 rounded-xl p-1">
        {tabs.map((tab, i) => (
          <button key={i} onClick={() => setActiveTab(i as 0 | 1 | 2)} className={`flex-1 py-2 rounded-lg text-xs font-mono uppercase tracking-wider flex items-center justify-center transition-colors ${activeTab === i ? "bg-primary/20 text-primary font-semibold" : "text-white/50 hover:text-white"}`}>
            {tab.label}
          </button>
        ))}
      </div>

      {/* Nell'area Nuovo FIR il modulo deve aprirsi subito: l'archivio resta nella scheda Formulari. */}
      {!creationMode && <div className="flex flex-col items-center gap-3 py-2">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-full bg-neon-green animate-pulse" />
          <span className="text-xs font-mono uppercase tracking-widest text-neon-green">Formulari Disponibili</span>
        </div>
        {!isStarted && !store.editingFirId ? (
          <div className="w-full space-y-2">
            {isLoadingMyForms ? (
              <div className="w-full py-4 rounded-2xl border border-border/40 bg-card/40 text-center text-xs font-mono text-muted-foreground">Caricamento FIR assegnati...</div>
            ) : (myForms ?? []).length > 0 ? (
              (myForms ?? []).map((form: any) => (
                <button key={form.id} onClick={() => handleOpenAssignedFir(form)} className="w-full rounded-2xl border border-neon-green/30 bg-neon-green/5 px-4 py-4 text-left hover:bg-neon-green/10 transition-colors">
                  <span className="block text-sm font-display text-neon-green tracking-wider">{form.numero_fir || "FIR senza numero"}</span>
                  <span className="block text-[10px] font-mono uppercase text-white/50">{form.status || "bozza"}</span>
                </button>
              ))
            ) : (
              <div className="w-full py-5 rounded-2xl border-2 border-dashed border-border/50 bg-card/30 text-center text-sm font-mono text-muted-foreground">
                Nessun FIR assegnato.
              </div>
            )}
          </div>
        ) : (
          <div className="w-full space-y-2">
            {d.selectedFirNumber && (
              <div className="text-center py-2 rounded-xl bg-neon-green/10 border border-neon-green/30">
                <span className="text-xs font-mono text-neon-green tracking-wider">{d.selectedFirNumber}</span>
              </div>
            )}
          </div>
        )}
      </div>}

      {/* Workflow Action Buttons */}
      {(creationMode || isStarted || store.editingFirId) && (
        <div className="space-y-2">
          {store.workflowStatus === 'bozza' && d.formatoFir !== "cartaceo" && isCheckingOfficialStatus && (
            <div className="w-full rounded-2xl border border-primary/30 bg-primary/10 px-4 py-4 text-center">
              <p className="text-sm font-display text-primary">VERIFICA STATO SUL RENTRI…</p>
              <p className="mt-1 text-[10px] font-mono text-muted-foreground">Nessun invio viene eseguito durante questo controllo.</p>
            </div>
          )}

          {store.workflowStatus === 'bozza' && d.formatoFir !== "cartaceo" && !isCheckingOfficialStatus && (
            <>
              <button onClick={handleInviaFirma} disabled={isSigning} className="w-full py-4 rounded-2xl bg-gradient-to-r from-yellow-600/80 to-yellow-500/80 text-background font-display text-base tracking-wider hover:opacity-90 transition-all disabled:opacity-50 flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(234,179,8,0.3)]">
                {isSigning ? <div className="w-5 h-5 border-2 border-background/50 border-t-background rounded-full animate-spin" /> : <Send className="h-5 w-5 icon-led" />}
                {isSigning ? "INVIO PARTENZA IN CORSO..." : "1 · EMETTI FIR E FIRMA LA PARTENZA"}
              </button>
              <p className="text-center text-[10px] font-mono uppercase tracking-wider text-white/50">
                Primo invio al RENTRI: numero ufficiale e QR validi per i controlli. Registro e giacenze restano fermi.
              </p>
              {Boolean(String(d.selectedFirNumber ?? "").trim()) && (
                <PartenzaXfirPanel
                  cliente={resolveSocietaId(activeTenantId, activeMnContext) as any}
                  numeroFir={String(d.selectedFirNumber).trim()}
                  datiTrasporto={{
                    trasportatore_id: 1,
                    tipo_trasporto: "Terrestre",
                    targa_automezzo: String(d.targaAutomezzo ?? "").replace(/\s+/g, "").toUpperCase(),
                    ...(String(d.targaRimorchio ?? "").trim()
                      ? { targa_rimorchio: String(d.targaRimorchio).replace(/\s+/g, "").toUpperCase() }
                      : {}),
                    conducente: {
                      nome: String(d.conducenteNomeCognome ?? "").trim().split(/\s+/)[0] ?? "",
                      cognome: String(d.conducenteNomeCognome ?? "").trim().split(/\s+/).slice(1).join(" "),
                    },
                    data_ora_inizio_trasporto:
                      String(d.oraDataInizioTrasporto ?? "").trim() || new Date().toISOString(),
                  }}
                  onPartito={() => useMNFIRStore.setState({ workflowStatus: "inviato" })}
                />
              )}
            </>
          )}


          {/* Tasto giallo sempre visibile: sul cartaceo «Salva e stampa», sul digitale resta «Emetti FIR e firma la partenza» (sopra) */}
          {store.workflowStatus === 'bozza' && d.formatoFir === "cartaceo" && (
            <button onClick={() => void handleSaveAndPrintCartaceo()} disabled={createFIR.isPending || silentSaveFIR.isPending} className="w-full py-3 rounded-2xl bg-amber-500/20 border border-amber-500/50 text-amber-200 font-display text-sm tracking-wider hover:bg-amber-500/30 transition-colors disabled:opacity-50 flex items-center justify-center gap-2">
              <Printer className="h-4 w-4" /> SALVA E STAMPA FIR CARTACEO
            </button>
          )}

          {/* Nessun "carica nel sistema" in compilazione: una bozza non tocca registro né giacenze.
              Il movimento nasce solo dalla firma del destinatario (digitale) o dalla conferma manuale (cartaceo). */}



          {rentriNonFirmato && store.workflowStatus !== 'chiuso' && (
            <div className="rounded-2xl border border-amber-500/50 bg-amber-500/10 px-3 py-3 text-center space-y-2">
              <p className="text-xs font-display uppercase tracking-widest text-amber-300">Inviato al RENTRI · firma partenza da fare sull'app RENTRI</p>
              <p className="text-[10px] font-mono text-white/70">
                Il formulario è registrato sul RENTRI: NON reinviarlo. Firma la partenza dall'app RENTRI; il QR comparirà qui appena il RENTRI conferma la firma.
              </p>
              <button
                type="button"
                onClick={async () => {
                  useMNFIRStore.setState({ workflowStatus: "bozza" });
                  setRentriNonFirmato(false);
                  if (store.editingFirId) {
                    try {
                      await silentSaveFIR.mutateAsync({ id: store.editingFirId, status: "bozza" } as any);
                    } catch { /* la correzione resta comunque possibile a schermo */ }
                  }
                  toast.success("Formulario riaperto: correggi i dati e rifai la firma di partenza.");
                }}
                className="w-full py-3 rounded-xl border border-amber-500/50 bg-amber-500/20 text-amber-100 font-display text-sm tracking-wider hover:bg-amber-500/30 transition-colors"
              >
                RIAPRI E CORREGGI IL FORMULARIO
              </button>
            </div>
          )}

          {store.workflowStatus === 'inviato' && (
            <>
              {officialEmissionAt && (
                <div className="rounded-xl border border-primary/30 bg-primary/10 px-3 py-2 text-center text-xs text-foreground">
                  Invio confermato dal RENTRI il {new Date(officialEmissionAt).toLocaleString("it-IT")}
                </div>
              )}
              <div className={`rounded-2xl border py-2 text-center ${qrCodeData ? "border-neon-green/30 bg-neon-green/5" : "border-destructive/40 bg-destructive/10"}`}>
                <p className={`text-xs font-display uppercase tracking-widest ${qrCodeData ? "text-neon-green" : "text-destructive"}`}>
                  {qrCodeData ? "Viaggio in corso" : "Viaggio bloccato: QR ufficiale assente"}
                </p>
                <p className="mt-0.5 text-[10px] font-mono text-white/60">
                  {qrCodeData ? "Partenza trasmessa al RENTRI · QR ufficiale valido" : "Recupera il QR dal RENTRI prima della partenza"}
                </p>
              </div>
              <button onClick={handleControlloPolizia} className="w-full py-4 rounded-2xl bg-gradient-to-r from-blue-600/80 to-blue-500/80 text-white font-display text-base tracking-wider hover:opacity-90 transition-all flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(59,130,246,0.3)]">
                <Shield className="h-5 w-5 icon-led" /> {qrCodeData ? "CONTROLLO POLIZIA (QR CODE)" : "RECUPERA QR UFFICIALE RENTRI"}
              </button>
              <button onClick={handleArrivato} disabled={!qrCodeData || inviandoArrivo} className="w-full py-4 rounded-2xl bg-gradient-to-r from-red-600/80 to-red-500/80 text-white font-display text-base tracking-wider hover:opacity-90 transition-all disabled:cursor-not-allowed disabled:opacity-40 flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(239,68,68,0.3)]">
                <MapPin className="h-5 w-5 icon-led" />
                {destinatarioSiamoNoi
                  ? "2 · SONO ARRIVATO: PESATA E FIRMA DESTINATARIO"
                  : "2 · CONTROLLA SE IL DESTINATARIO HA CHIUSO IL FIR"}
              </button>
              <p className="text-center text-[10px] font-mono uppercase tracking-wider text-white/50">
                {destinatarioSiamoNoi
                  ? "Secondo invio al RENTRI: peso reale ed esito. Solo qui il formulario si chiude e le giacenze si aggiornano."
                  : "Il formulario lo chiude il destinatario dal suo gestionale. Qui l’app legge dal RENTRI, senza inviare nulla: se la firma c’è, recupera peso ed esito e chiude il viaggio."}
              </p>

            </>

          )}

          {store.workflowStatus === 'chiuso' && (
            <>
              <div className="text-center py-4 rounded-2xl bg-destructive/10 border border-destructive/30">
                <p className="text-destructive font-display text-sm tracking-wider">🏁 FIR CHIUSO DEFINITIVAMENTE</p>
                {d.pesoRicevuto && <p className="text-xs text-white/60 mt-1 font-mono">Peso a destino: {d.pesoRicevuto} Kg</p>}
              </div>
              {d.selectedFirNumber && (
                <div className="space-y-2">
                  <button onClick={handleControlloPolizia} className="w-full py-3 rounded-xl bg-neon-cyan/10 border border-neon-cyan/20 text-neon-cyan font-display text-sm flex items-center justify-center gap-2 hover:bg-neon-cyan/20 transition-colors">
                    <Download className="h-4 w-4" /> Recupera PDF e QR ufficiali RENTRI
                  </button>
                  <button onClick={handleDownloadSummaryPdf} className="w-full py-3 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-400 font-display text-sm flex items-center justify-center gap-2 hover:bg-blue-500/20 transition-colors">
                    <FileText className="h-4 w-4" /> Scarica Riepilogo Viaggio
                  </button>
                </div>
              )}
              <button onClick={handleNewFIR} className="w-full py-4 rounded-2xl border-2 border-neon-green/40 bg-neon-green/5 text-neon-green font-display text-base tracking-widest hover:bg-neon-green/10 transition-all flex items-center justify-center gap-3">
                <Plus className="h-5 w-5" /> NUOVO FIR
              </button>
            </>
          )}

          {/* Controllo Strada – QR Code + Riepilogo */}
          {showControlloStrada && store.workflowStatus === 'inviato' && (
            <div className="rounded-2xl border border-blue-500/30 overflow-hidden">
              <div className="bg-white p-6 flex flex-col items-center gap-4" style={{ backgroundColor: '#FFFFFF' }}>
                {qrCodeData ? (
                  <>
                    <p className="text-gray-500 text-[10px] font-mono uppercase tracking-wider">QR Code Ufficiale RENTRI</p>
                    <img src={qrCodeData} alt="QR Code RENTRI" className="w-72 h-72 object-contain" style={{ imageRendering: 'crisp-edges' }} />
                     <p className="text-gray-500 text-[9px] font-mono text-center max-w-[280px]">Dati di vidimazione RENTRI firmati: Base45, CBOR e COSE_Sign1; verifica anche offline.</p>
                  </>
                ) : (
                  <div className="w-72 h-72 flex flex-col items-center justify-center border-2 border-dashed border-amber-400 rounded-xl bg-amber-50 gap-3">
                    <Shield className="h-10 w-10 text-amber-500" />
                    <p className="text-amber-700 text-sm text-center font-semibold px-4">In attesa di ricezione QR Code ufficiale dal RENTRI</p>
                  </div>
                )}
                <p className="text-black font-mono text-lg font-bold tracking-wider">{d.selectedFirNumber || "N/A"}</p>
              </div>
              <div className="bg-card/80 p-4 text-xs font-mono text-muted-foreground">
                I dati essenziali ufficiali sono nel PDF RENTRI recuperato sopra. L’app non li ricostruisce né li sostituisce.
              </div>
              <div className="bg-card/60 p-3 flex gap-2">
                <button onClick={handleDownloadSummaryPdf} className="flex-1 py-3 rounded-xl bg-primary/10 border border-primary/20 text-primary font-display text-sm flex items-center justify-center gap-2 hover:bg-primary/20 transition-colors">
                  <Download className="h-4 w-4" /> Scarica Riepilogo
                </button>
                <button
                  onClick={() => void handlePrintFormulario(false)}
                  className="flex-1 py-3 rounded-xl bg-neon-cyan/10 border border-neon-cyan/20 text-neon-cyan font-display text-sm flex items-center justify-center gap-2 hover:bg-neon-cyan/20 transition-colors"
                >
                  <FileText className="h-4 w-4" /> PDF ufficiale compilato
                </button>
                <button onClick={() => setShowControlloStrada(false)} className="py-3 px-4 rounded-xl bg-muted/20 border border-border/30 text-muted-foreground font-display text-sm hover:bg-muted/30 transition-colors">Chiudi</button>
              </div>
              {pdfBlobUrl && (
                <div className="bg-card/60 px-3 pb-3">
                  <button
                    onClick={() => window.open(pdfBlobUrl, "_blank", "noopener,noreferrer")}
                    className="w-full py-2 rounded-xl border border-border/30 text-muted-foreground font-display text-[10px] tracking-wider hover:bg-muted/20 transition-colors"
                  >
                    Apri originale RENTRI non compilato
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Il modulo compilato resta sempre consultabile e stampabile, anche dopo invio/chiusura.
          Le operazioni secondarie stanno in una tendina compatta (richiesta ufficio 19/11/2026). */}
      {(creationMode || isStarted || store.editingFirId) && (
        <div className="rounded-xl border border-border/40 bg-card/40">
          <button
            type="button"
            onClick={() => setOperazioniAperte((v) => !v)}
            className="w-full flex items-center justify-between px-3 py-2 text-xs font-display tracking-wider text-white/80 hover:bg-muted/20 rounded-xl"
          >
            <span>OPERAZIONI PER FIR</span>
            {operazioniAperte ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
          {operazioniAperte && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-2 pt-0">
              <button onClick={() => void handlePrintFormulario(false)} className="py-1.5 px-2 rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-300 text-[11px] flex items-center gap-1.5 hover:bg-sky-500/20 transition-colors">
                <Printer className="h-3 w-3" /> Anteprima e stampa modulo compilato
              </button>
              <button onClick={() => void handlePrintDocumentoViaggio()} className="py-1.5 px-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-[11px] flex items-center gap-1.5 hover:bg-emerald-500/20 transition-colors">
                <Printer className="h-3 w-3" /> Stampa documento di viaggio (QR ufficiale)
              </button>
              {store.workflowStatus !== 'chiuso' && (
                <>
                  <button onClick={handleSaveDraft} disabled={createFIR.isPending || silentSaveFIR.isPending} className="py-1.5 px-2 rounded-lg border border-neon-cyan/20 bg-neon-cyan/10 text-neon-cyan text-[11px] flex items-center gap-1.5 hover:bg-neon-cyan/20 transition-colors disabled:opacity-50">
                    <Save className="h-3 w-3" /> Metti in bozza
                  </button>
                  <button onClick={() => { if (window.confirm("La bozza corrente verrà salvata automaticamente. Vuoi procedere con un nuovo formulario?")) handleNewFIR(); }} disabled={createFIR.isPending} className="py-1.5 px-2 rounded-lg border border-primary/20 bg-primary/10 text-primary text-[11px] flex items-center gap-1.5 hover:bg-primary/20 transition-colors disabled:opacity-50">
                    <Plus className="h-3 w-3" /> Nuovo FIR
                  </button>
                  <button onClick={handleResetForm} className="py-1.5 px-2 rounded-lg border border-red-500/30 bg-red-500/10 text-red-300 text-[11px] flex items-center gap-1.5 hover:bg-red-500/20 transition-colors sm:col-span-2">
                    <RotateCcw className="h-3 w-3" /> Svuota formulario
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Crea fattura dal formulario (solo ufficio/admin) */}
      {enableFatturazione && (creationMode || isStarted || store.editingFirId) && (
        <button
          onClick={() => void apriCreaFattura()}
          className="w-full py-3 rounded-2xl bg-neon-green/15 border border-neon-green/40 text-neon-green font-display text-sm flex items-center justify-center gap-2 hover:bg-neon-green/25 transition-colors"
        >
          <Receipt className="h-4 w-4" /> CREA FATTURA DA QUESTO FORMULARIO
        </button>
      )}


      {/* Data Emissione + Registro */}
      <div className="p-4 rounded-2xl bg-card/60 border border-border/30">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Data Emissione</label>
            <input type="date" value={d.dataEmissione} onChange={(e) => u("dataEmissione", e.target.value)} onWheel={preserveValueOnWheel} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary" />
          </div>
          <div>
            <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Registro</label>
            <div className="flex gap-1 mb-2">
              <button onClick={() => u("registroSi", true)} className={`flex-1 py-1.5 rounded-lg text-xs font-display transition-colors ${d.registroSi ? "bg-primary text-primary-foreground" : "bg-secondary/50 text-white/50 border border-border"}`}>SÌ</button>
              <button onClick={() => u("registroSi", false)} className={`flex-1 py-1.5 rounded-lg text-xs font-display transition-colors ${!d.registroSi ? "bg-primary text-primary-foreground" : "bg-secondary/50 text-white/50 border border-border"}`}>NO</button>
            </div>
            {d.registroSi && <Field label="N° Registro" value={d.numeroRegistro} onChange={(v) => u("numeroRegistro", v)} />}
          </div>
        </div>
      </div>

      {/* ═══════ PAGINA 1 - PRINCIPALE ═══════ */}
      {activeTab === 0 && (
        <div className="space-y-3">
          {/* ALL FIELDS EDITABLE — NO LOCKS */}
          <Section title="1. Produttore / Detentore" alwaysOpen onClear={() => clearFields(["produttoreDenominazione","produttoreUnitaLocale","produttoreCF","produttoreNumeroAut","produttoreTipoAut","produttoreLuogoProduzioneDiverso","produttoreDataAut","cantiereIndirizzo","cantiereComune","cantiereProvincia","cantiereCAP","isDetentore","detentoreDenominazione","detentoreUnitaLocale","detentoreCF","detentoreNumeroAut","detentoreTipoAut"])}>
            <PresetAziendaSelector
              label="Preset Multyproget / Niyol"
              ruolo="PRODUTTORE"
              initialCf={d.produttoreCF}
              onSelectAzienda={(a) => {

                u("produttoreDenominazione", a.nome);
                u("produttoreUnitaLocale", a.indirizzo);
                u("produttoreCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => {
                u("produttoreNumeroAut", aut.numero);
                u("produttoreTipoAut", aut.tipo);
                u("produttoreDataAut", aut.data);
              }}
              onSelectCantiere={(c) => {
                u("cantiereIndirizzo", c.indirizzo);
                u("cantiereComune", c.comune);
                u("cantiereProvincia", c.provincia);
                u("cantiereCAP", c.cap);
                u("produttoreLuogoProduzioneDiverso", c.denominazione);
              }}
              onSelectPartnerDefault={(p) => {
                if (!p.ruolo.startsWith("VETTORE")) return;
                u("trasportatoreDenominazione", p.nome);
                u("trasportatoreSituatoIn", p.indirizzo);
              }}
            />

            <Field label="Denominazione" value={d.produttoreDenominazione} onChange={(v) => u("produttoreDenominazione", v)} placeholder="Ragione sociale" />
            <Field label="Unità locale / Indirizzo" value={d.produttoreUnitaLocale} onChange={(v) => updateFirField("produttoreUnitaLocale", v)} placeholder="Indirizzo completo" rentriError={rentriFieldErrors.produttoreUnitaLocale} />
            <Field label="Codice Fiscale / P.IVA" value={d.produttoreCF} onChange={(v) => updateFirField("produttoreCF", v)} rentriError={rentriFieldErrors.produttoreCF} />
            <Row>
              <Field label="RENTRI / Autorizzazione" value={d.produttoreNumeroAut} onChange={(v) => updateFirField("produttoreNumeroAut", v)} rentriError={rentriFieldErrors.produttoreNumeroAut} />
              <TipoAutField label="Tipo Aut." value={d.produttoreTipoAut} onChange={(v) => updateFirField("produttoreTipoAut", v)} rentriError={rentriFieldErrors.produttoreTipoAut} />
            </Row>
            <Field label="Data Autorizzazione" value={d.produttoreDataAut} onChange={(v) => u("produttoreDataAut", v)} type="date" />

            {/* Cantiere / luogo di produzione: fa parte dei dati del produttore */}
            <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 space-y-3">
              <p className="text-[10px] font-mono uppercase tracking-wider text-blue-300">Cantiere / luogo di produzione (se diverso dall'unità locale)</p>
              <LuogoComuneFields
                produttoreCF={d.produttoreCF}
                value={{ indirizzo: d.cantiereIndirizzo, comune: d.cantiereComune, provincia: d.cantiereProvincia, cap: d.cantiereCAP }}
                onChange={(p) => {
                  if (p.indirizzo !== undefined) u("cantiereIndirizzo", p.indirizzo);
                  if (p.comune !== undefined) u("cantiereComune", p.comune);
                  if (p.provincia !== undefined) u("cantiereProvincia", p.provincia);
                  if (p.cap !== undefined) u("cantiereCAP", p.cap);
                }}
              />
              {d.produttoreLuogoProduzioneDiverso && (
                <Field label="Luogo produzione (testo libero)" value={d.produttoreLuogoProduzioneDiverso} onChange={(v) => u("produttoreLuogoProduzioneDiverso", v)} />
              )}
            </div>
            <Check label="Detentore diverso dal produttore" checked={d.isDetentore} onChange={(v) => u("isDetentore", v)} />
            {d.isDetentore && (
              <>
                <PresetAziendaSelector
                  label="Anagrafica detentore"
                  ruolo="PRODUTTORE"
                  onSelectAzienda={(a) => {
                    u("detentoreDenominazione", a.nome);
                    u("detentoreUnitaLocale", a.indirizzo);
                    u("detentoreCF", a.piva || a.cf);
                  }}
                  onSelectAutorizzazione={(aut) => {
                    u("detentoreNumeroAut", aut.numero);
                    u("detentoreTipoAut", aut.tipo);
                  }}
                />
                <Field label="Detentore - Denominazione" value={d.detentoreDenominazione} onChange={(v) => u("detentoreDenominazione", v)} />
                <Field label="Detentore - Unità locale" value={d.detentoreUnitaLocale} onChange={(v) => u("detentoreUnitaLocale", v)} />
                <Field label="Detentore - CF" value={d.detentoreCF} onChange={(v) => u("detentoreCF", v)} />
                <Row>
                  <Field label="N° Aut." value={d.detentoreNumeroAut} onChange={(v) => u("detentoreNumeroAut", v)} />
                  <Field label="Tipo Aut." value={d.detentoreTipoAut} onChange={(v) => u("detentoreTipoAut", v)} />
                </Row>
              </>
            )}
          </Section>

          <Section title="3. Destinatario" alwaysOpen onClear={() => clearFields(["destinatarioDenominazione","destinatarioUnitaLocale","destinatarioCF","destinatarioOperazione","destinatarioCodiceOperazione","destinatarioNumeroAut","destinatarioTipoAut","destinatarioDataAut"])}>
            <PresetAziendaSelector
              label="Anagrafica destinatari"
              ruolo="DESTINATARIO"
              initialCf={d.destinatarioCF}
              onSelectAzienda={(a) => {
                u("destinatarioDenominazione", a.nome);
                u("destinatarioUnitaLocale", a.indirizzo);
                u("destinatarioCF", a.piva || a.cf);
              }}
              onSelectUnitaLocale={(s) => u("destinatarioUnitaLocale", s.indirizzo)}
              onSelectAutorizzazione={(aut) => {
                u("destinatarioNumeroAut", aut.numero);
                u("destinatarioTipoAut", aut.tipo);
                u("destinatarioDataAut", aut.data);
              }}
            />

            <Field label="Denominazione" value={d.destinatarioDenominazione} onChange={(v) => u("destinatarioDenominazione", v)} placeholder="Ragione sociale impianto" />
            <Field label="Indirizzo di scarico (sede operativa)" value={d.destinatarioUnitaLocale} onChange={(v) => updateFirField("destinatarioUnitaLocale", v)} placeholder="Indirizzo dove il rifiuto viene realmente scaricato" rentriError={rentriFieldErrors.destinatarioUnitaLocale} />
            <Field label="Codice Fiscale / P.IVA" value={d.destinatarioCF} onChange={(v) => updateFirField("destinatarioCF", v)} rentriError={rentriFieldErrors.destinatarioCF} />
            <Row>
              <Field label="N° Autorizzazione" value={d.destinatarioNumeroAut} onChange={(v) => updateFirField("destinatarioNumeroAut", v)} rentriError={rentriFieldErrors.destinatarioNumeroAut} />
              <TipoAutField label="Tipo Aut." value={d.destinatarioTipoAut} onChange={(v) => updateFirField("destinatarioTipoAut", v)} rentriError={rentriFieldErrors.destinatarioTipoAut} />
            </Row>
            <Field label="Data Autorizzazione" value={d.destinatarioDataAut} onChange={(v) => u("destinatarioDataAut", v)} type="date" />
            <DestinazioneField
              value={d.destinatarioCodiceOperazione}
              onChange={(codice) => {
                updateFirField("destinatarioCodiceOperazione", codice);
                if (codice) u("destinatarioOperazione", codice.startsWith("D") ? "D" : "R");
              }}
              rentriError={rentriFieldErrors.destinatarioCodiceOperazione}
            />
          </Section>

          <Section title="4. Trasportatore" alwaysOpen onClear={() => clearFields(["trasportatoreDenominazione","trasportatoreCF","trasportatoreNumeroAlbo","trasportatoreDataAlbo","trasportatoreSituatoIn","trasportatoreNomeAutista"])}>
            <PresetAziendaSelector
              label="Preset Multyproget / Niyol"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("trasportatoreDenominazione", a.nome);
                u("trasportatoreCF", a.piva || a.cf);
                u("trasportatoreSituatoIn", a.indirizzo);
              }}
              onSelectAutorizzazione={(aut) => {
                u("trasportatoreNumeroAlbo", aut.numero);
                u("trasportatoreDataAlbo", aut.data);
              }}
              onSelectTarga={(t) => {
                u("targaAutomezzo", t.targa);
                if (t.rimorchio) u("targaRimorchio", t.rimorchio);
                // la targa non decide l'autista: il conducente abituale entra solo se non ce n'è già uno
                if (t.conducente && !String(useMNFIRStore.getState().data.conducenteNomeCognome ?? "").trim()) {
                  u("conducenteNomeCognome", t.conducente);
                  u("trasportatoreNomeAutista", t.conducente);
                }
              }}
              onSelectConducente={(c) => {
                const nomeCompleto = [c.cognome, c.nome].filter(Boolean).join(" ");
                u("conducenteNomeCognome", nomeCompleto);
                u("trasportatoreNomeAutista", nomeCompleto);
              }}
            />

            <RicercaConducenteTarga
              onSelect={({ conducente, targa, rimorchio, conducenteAbituale }) => {
                const gia = String(useMNFIRStore.getState().data.conducenteNomeCognome ?? "").trim();
                const chi = conducente || (!gia ? conducenteAbituale : "");
                if (chi) {
                  u("conducenteNomeCognome", chi);
                  u("trasportatoreNomeAutista", chi);
                }
                if (targa) u("targaAutomezzo", targa);
                if (rimorchio) u("targaRimorchio", rimorchio);
              }}
            />
            <Field label="Denominazione" value={d.trasportatoreDenominazione} onChange={(v) => u("trasportatoreDenominazione", v)} />
            <Field label="Codice Fiscale / P.IVA" value={d.trasportatoreCF} onChange={(v) => u("trasportatoreCF", v)} />
            <Row>
              <Field label="N° Iscrizione Albo" value={d.trasportatoreNumeroAlbo} onChange={(v) => updateFirField("trasportatoreNumeroAlbo", v)} rentriError={rentriFieldErrors.trasportatoreNumeroAlbo} />
              <Field label="Data Iscrizione" value={d.trasportatoreDataAlbo} onChange={(v) => u("trasportatoreDataAlbo", v)} type="date" />
            </Row>
            <Field label="Situato in" value={d.trasportatoreSituatoIn} onChange={(v) => u("trasportatoreSituatoIn", v)} />
            <Field label="Nome Autista" value={d.trasportatoreNomeAutista} onChange={(v) => {
              u("trasportatoreNomeAutista", v);
              u("conducenteNomeCognome", v);
            }} />
          </Section>

          <Section title="6. Caratteristiche del Rifiuto" alwaysOpen onClear={() => clearFields(["codiceEER","descrizione","statoFisico","provenienza","quantita","quantitaLitri","aspettoEsteriore","numeroColli","verificatoPartenza","caratteristicheHP"])}>
            <CerPickerField
              label="Codice EER / CER"
              value={d.codiceEER}
              onChange={(v) => updateFirField("codiceEER", v)}
              onSelect={(codice, descrizione) => {
                u("codiceEER", codice);
                if (descrizione) u("descrizione", descrizione);
              }}
              placeholder="es. 17 04 05 — cerca codice o descrizione"
              error={rentriFieldErrors.codiceEER}
            />
            <Field label="Descrizione Rifiuto" value={d.descrizione} onChange={(v) => u("descrizione", v)} placeholder="Descrizione del rifiuto" />
            <Row>
              <div>
                <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Stato Fisico</label>
                <select value={d.statoFisico} onChange={(e) => u("statoFisico", e.target.value)} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  <option value="">--</option>
                  {STATI_FISICI_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Provenienza</label>
                <select value={d.provenienza} onChange={(e) => u("provenienza", e.target.value as "urbano" | "speciale")} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  <option value="speciale">Speciale</option>
                  <option value="urbano">Urbano</option>
                </select>
              </div>
            </Row>
            <Row>
              <Field label="Quantità (Kg)" value={d.quantita} onChange={(v) => u("quantita", v)} placeholder="0" />
              <Field label="Quantità (Litri)" value={d.quantitaLitri} onChange={(v) => u("quantitaLitri", v)} placeholder="0" />
            </Row>
            <Row>
              <div>
                <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Aspetto Esteriore</label>
                <select value={d.aspettoEsteriore} onChange={(e) => u("aspettoEsteriore", e.target.value as "colli" | "rinfusa")} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  <option value="colli">Colli</option>
                  <option value="rinfusa">Rinfusa</option>
                </select>
              </div>
              <Field label="N° Colli" value={d.numeroColli} onChange={(v) => u("numeroColli", v)} />
            </Row>
            <Check label="Verificato in partenza" checked={d.verificatoPartenza} onChange={(v) => u("verificatoPartenza", v)} />
            <HpSelector value={d.caratteristicheHP} onChange={(v) => u("caratteristicheHP", v)} codiceEER={d.codiceEER} />
          </Section>

          <Section title="8-9. Conducente e Trasporto" alwaysOpen onClear={() => clearFields(["conducenteNomeCognome","oraDataInizioTrasporto","oraInizioTrasporto","targaAutomezzo","targaRimorchio","percorsoDiverso"])}>
            <PresetAziendaSelector
              label="Conducenti e mezzi del trasportatore"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("trasportatoreDenominazione", a.nome);
                u("trasportatoreCF", a.piva || a.cf);
                u("trasportatoreSituatoIn", a.indirizzo);
              }}
              onSelectAutorizzazione={(aut) => {
                u("trasportatoreNumeroAlbo", aut.numero);
                u("trasportatoreDataAlbo", aut.data);
              }}
              onSelectTarga={(t) => {
                u("targaAutomezzo", t.targa);
                if (t.rimorchio) u("targaRimorchio", t.rimorchio);
                // la targa non decide l'autista: il conducente abituale entra solo se non ce n'è già uno
                if (t.conducente && !String(useMNFIRStore.getState().data.conducenteNomeCognome ?? "").trim()) {
                  u("conducenteNomeCognome", t.conducente);
                  u("trasportatoreNomeAutista", t.conducente);
                }
              }}
              onSelectConducente={(c) => {
                const nomeCompleto = [c.cognome, c.nome].filter(Boolean).join(" ");
                u("conducenteNomeCognome", nomeCompleto);
                u("trasportatoreNomeAutista", nomeCompleto);
              }}
            />
            <RicercaConducenteTarga
              onSelect={({ conducente, targa, rimorchio, conducenteAbituale }) => {
                const gia = String(useMNFIRStore.getState().data.conducenteNomeCognome ?? "").trim();
                const chi = conducente || (!gia ? conducenteAbituale : "");
                if (chi) {
                  u("conducenteNomeCognome", chi);
                  u("trasportatoreNomeAutista", chi);
                }
                if (targa) u("targaAutomezzo", targa);
                if (rimorchio) u("targaRimorchio", rimorchio);
              }}
            />
            <Field label="Conducente - Nome e Cognome" value={d.conducenteNomeCognome} onChange={(v) => {
              u("conducenteNomeCognome", v);
              u("trasportatoreNomeAutista", v);
            }} />
            <Row>
              <Field label="Data Inizio Trasporto" value={d.oraDataInizioTrasporto} onChange={(v) => u("oraDataInizioTrasporto", v)} type="date" />
              <Field label="Ora Inizio" value={d.oraInizioTrasporto} onChange={(v) => u("oraInizioTrasporto", v)} type="time" />
            </Row>
            <Row>
              <Field label="Targa Automezzo" value={d.targaAutomezzo} onChange={(v) => u("targaAutomezzo", v)} placeholder="AA 000 BB" />
              <Field label="Targa Rimorchio" value={d.targaRimorchio} onChange={(v) => u("targaRimorchio", v)} />
            </Row>
            <Field label="Percorso diverso dal più breve" value={d.percorsoDiverso} onChange={(v) => u("percorsoDiverso", v)} />
          </Section>

          {/* INTERMEDIARIO — ALL FIELDS EDITABLE, NO LOCK */}
          <Section title="5. Intermediario / Commerciante" onClear={() => clearFields(["intermediarioDenominazione","intermediarioCF","intermediarioNumeroAlbo"])}>
            <PresetAziendaSelector
              label="Preset anagrafica intermediari"
              ruolo="INTERMEDIARIO"
              onSelectAzienda={(a) => {
                u("intermediarioDenominazione", a.nome);
                u("intermediarioCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => {
                u("intermediarioNumeroAlbo", aut.numero);
              }}
            />
            <Field label="Denominazione" value={d.intermediarioDenominazione} onChange={(v) => u("intermediarioDenominazione", v)} />

            <Field label="Codice Fiscale / P.IVA" value={d.intermediarioCF} onChange={(v) => u("intermediarioCF", v)} />
            <Field label="N° Iscrizione Albo (Cod.RS)" value={d.intermediarioNumeroAlbo} onChange={(v) => u("intermediarioNumeroAlbo", v)} />
          </Section>

          <Section title="Analisi e Classificazione" onClear={() => clearFields(["analisiRapportiProva","analisiNumero","analisiValidaAl","classificazione","classificazioneNumero","classificazioneValidaAl"])}>
            <Check label="Analisi / Rapporti di prova" checked={d.analisiRapportiProva} onChange={(v) => u("analisiRapportiProva", v)} />
            {d.analisiRapportiProva && (
              <Row>
                <Field label="N° Documento" value={d.analisiNumero} onChange={(v) => u("analisiNumero", v)} />
                <Field label="Valido al" value={d.analisiValidaAl} onChange={(v) => u("analisiValidaAl", v)} type="date" />
              </Row>
            )}
            <Check label="Classificazione" checked={d.classificazione} onChange={(v) => u("classificazione", v)} />
            {d.classificazione && (
              <Row>
                <Field label="N° Documento" value={d.classificazioneNumero} onChange={(v) => u("classificazioneNumero", v)} />
                <Field label="Valido al" value={d.classificazioneValidaAl} onChange={(v) => u("classificazioneValidaAl", v)} type="date" />
              </Row>
            )}
          </Section>

          <Section title="7. Trasporto ADR / Merci Pericolose" onClear={() => clearFields(["trasportoADR","adrClassePericolo","adrNumeroONU","adrNote"])}>
            <Check label="Trasporto soggetto a normativa ADR" checked={d.trasportoADR} onChange={(v) => u("trasportoADR", v)} />
            {d.trasportoADR && (
              <>
                <Row>
                  <Field label="Classe Pericolo" value={d.adrClassePericolo} onChange={(v) => u("adrClassePericolo", v)} />
                  <Field label="N° ONU" value={d.adrNumeroONU} onChange={(v) => u("adrNumeroONU", v)} />
                </Row>
                <Field label="Note ADR" value={d.adrNote} onChange={(v) => u("adrNote", v)} />
              </>
            )}
          </Section>

          <Section title="10. Allegati" onClear={() => clearFields(["allegatoMicroraccolta","allegatoIntermodale"])}>
            <Check label="Allegato microraccolta" checked={d.allegatoMicroraccolta} onChange={(v) => u("allegatoMicroraccolta", v)} />
            <Check label="Allegato intermodale" checked={d.allegatoIntermodale} onChange={(v) => u("allegatoIntermodale", v)} />
          </Section>

          <Section title="11. Registro" onClear={() => clearFields(["registroSi","numeroRegistro","dataEmissione"])}>
            <Check label="Registro cronologico SI" checked={d.registroSi} onChange={(v) => u("registroSi", v)} />
            <Field label="N° Annotazione Registro" value={d.numeroRegistro} onChange={(v) => u("numeroRegistro", v)} />
            <Field label="Data Emissione" value={d.dataEmissione} onChange={(v) => u("dataEmissione", v)} type="date" />
          </Section>

          <Section title="12. Accettazione Destinatario" defaultOpen={Boolean(d.dataOraArrivo || d.dataFineTrasporto || d.oraFineTrasporto || d.pesoRicevuto)} onClear={() => clearFields(["dataOraArrivo","dataFineTrasporto","oraFineTrasporto","accettazione","quantitaAccettata","causaleRespingimento","motivazioneRespingimento","pesoRicevuto","dataRicezione","oraRicezione","inAttesaVerificaAnalitica"])}>
            <Row>
              <Field label="Data Arrivo" value={d.dataOraArrivo} onChange={(v) => u("dataOraArrivo", v)} type="datetime-local" />
              <div>
                <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Accettazione</label>
                <select value={d.accettazione} onChange={(e) => u("accettazione", e.target.value as any)} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  <option value="">--</option>
                  <option value="intero">Accettato per intero</option>
                  <option value="parziale">Accettato parzialmente</option>
                  <option value="respinto">Respinto</option>
                </select>
              </div>
            </Row>
            {d.accettazione === "parziale" && <Field label="Quantità Accettata (Kg)" value={d.quantitaAccettata} onChange={(v) => u("quantitaAccettata", v)} />}
            {d.accettazione === "respinto" && (
              <>
                <Field label="Causale Respingimento" value={d.causaleRespingimento} onChange={(v) => u("causaleRespingimento", v)} />
                <Field label="Motivazione" value={d.motivazioneRespingimento} onChange={(v) => u("motivazioneRespingimento", v)} />
              </>
            )}
            <Field label="Peso Ricevuto (Kg)" value={d.pesoRicevuto} onChange={(v) => u("pesoRicevuto", v)} />
            <Row>
              <Field label="Data fine trasporto" value={d.dataFineTrasporto || d.dataRicezione} onChange={(v) => { u("dataFineTrasporto", v); u("dataRicezione", v); }} type="date" />
              <Field label="Ora fine trasporto" value={d.oraFineTrasporto || d.oraRicezione} onChange={(v) => { u("oraFineTrasporto", v); u("oraRicezione", v); }} type="time" />
            </Row>
            <Check label="In attesa di verifica analitica" checked={d.inAttesaVerificaAnalitica} onChange={(v) => u("inAttesaVerificaAnalitica", v)} />
          </Section>

          <Section title="15. Sosta tecnica (sospensione del trasporto)" onClear={() => clearFields(["sosta1Luogo","sosta1Inizio","sosta1Fine"])}>
            <p className="text-xs text-white/60 mb-2">
              Corrisponde al punto 15 del formulario cartaceo. Le soste 2 e 3 si compilano nella pagina "Trasbordo / Soste".
            </p>
            <Field label="Luogo della sosta" value={d.sosta1Luogo} onChange={(v) => u("sosta1Luogo", v)} />
            <Row>
              <Field label="Inizio Sospensione" value={d.sosta1Inizio} onChange={(v) => u("sosta1Inizio", v)} type="datetime-local" />
              <Field label="Fine Sospensione" value={d.sosta1Fine} onChange={(v) => u("sosta1Fine", v)} type="datetime-local" />
            </Row>
          </Section>

          <Section title="17. Annotazioni" onClear={() => clearFields(["annotazioni"])}>
            <TextArea label="Annotazioni" value={d.annotazioni} onChange={(v) => u("annotazioni", v)} rows={3} />
          </Section>
        </div>
      )}

      {/* ═══════ PAGINA 2 - TRASBORDO ═══════ */}
      {activeTab === 1 && (
        <div className="space-y-3">
          <Section title="13. Trasbordo Parziale" onClear={() => clearFields(["trasbordoParzDenominazione","trasbordoParzCF","trasbordoParzAlbo","trasbordoParzCausale","trasbordoParzQuantitaResidua","trasbordoParzNuovoFir"])}>
            <PresetAziendaSelector
              label="Anagrafica nuovo trasportatore"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("trasbordoParzDenominazione", a.nome);
                u("trasbordoParzCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => u("trasbordoParzAlbo", aut.numero)}
            />
            <Field label="Nuovo Trasportatore - Denominazione" value={d.trasbordoParzDenominazione} onChange={(v) => u("trasbordoParzDenominazione", v)} />
            <Field label="Codice Fiscale" value={d.trasbordoParzCF} onChange={(v) => u("trasbordoParzCF", v)} />
            <Field label="N° Iscrizione Albo" value={d.trasbordoParzAlbo} onChange={(v) => u("trasbordoParzAlbo", v)} />
            <Field label="Causale" value={d.trasbordoParzCausale} onChange={(v) => u("trasbordoParzCausale", v)} />
            <Row>
              <Field label="Quantità Residua (Kg)" value={d.trasbordoParzQuantitaResidua} onChange={(v) => u("trasbordoParzQuantitaResidua", v)} />
              <Field label="N° Nuovo FIR" value={d.trasbordoParzNuovoFir} onChange={(v) => u("trasbordoParzNuovoFir", v)} />
            </Row>
          </Section>

          <Section title="Trasbordo Totale" onClear={() => clearFields(["trasbordoTotDenominazione","trasbordoTotCF","trasbordoTotAlbo","trasbordoTotTarga","trasbordoTotRimorchio","trasbordoTotConducente","trasbordoTotDataPresaCarico"])}>
            <PresetAziendaSelector
              label="Anagrafica nuovo trasportatore"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("trasbordoTotDenominazione", a.nome);
                u("trasbordoTotCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => u("trasbordoTotAlbo", aut.numero)}
              onSelectTarga={(t) => {
                u("trasbordoTotTarga", t.targa);
                if (t.rimorchio) u("trasbordoTotRimorchio", t.rimorchio);
                if (t.conducente) u("trasbordoTotConducente", t.conducente);
              }}
              onSelectConducente={(c) => u("trasbordoTotConducente", [c.cognome, c.nome].filter(Boolean).join(" "))}
            />
            <Field label="Nuovo Trasportatore - Denominazione" value={d.trasbordoTotDenominazione} onChange={(v) => u("trasbordoTotDenominazione", v)} />
            <Field label="Codice Fiscale" value={d.trasbordoTotCF} onChange={(v) => u("trasbordoTotCF", v)} />
            <Field label="N° Iscrizione Albo" value={d.trasbordoTotAlbo} onChange={(v) => u("trasbordoTotAlbo", v)} />
            <Row>
              <Field label="Targa Nuovo Mezzo" value={d.trasbordoTotTarga} onChange={(v) => u("trasbordoTotTarga", v)} />
              <Field label="Targa Rimorchio" value={d.trasbordoTotRimorchio} onChange={(v) => u("trasbordoTotRimorchio", v)} />
            </Row>
            <Field label="Conducente" value={d.trasbordoTotConducente} onChange={(v) => u("trasbordoTotConducente", v)} />
            <Field label="Data/Ora Presa in Carico" value={d.trasbordoTotDataPresaCarico} onChange={(v) => u("trasbordoTotDataPresaCarico", v)} type="datetime-local" />
          </Section>

          <Section title="15. Soste Tecniche (punto 15 FIR cartaceo)" onClear={() => clearFields(["sosta1Luogo","sosta1Inizio","sosta1Fine","sosta2Luogo","sosta2Inizio","sosta2Fine","sosta3Luogo","sosta3Inizio","sosta3Fine"])}>
            <p className="text-xs text-white/60 mb-2">Sosta 1</p>
            <Field label="Luogo" value={d.sosta1Luogo} onChange={(v) => u("sosta1Luogo", v)} />
            <Row>
              <Field label="Inizio Sospensione" value={d.sosta1Inizio} onChange={(v) => u("sosta1Inizio", v)} type="datetime-local" />
              <Field label="Fine Sospensione" value={d.sosta1Fine} onChange={(v) => u("sosta1Fine", v)} type="datetime-local" />
            </Row>
            <p className="text-xs text-white/60 mb-2 mt-3">Sosta 2</p>
            <Field label="Luogo" value={d.sosta2Luogo} onChange={(v) => u("sosta2Luogo", v)} />
            <Row>
              <Field label="Inizio Sospensione" value={d.sosta2Inizio} onChange={(v) => u("sosta2Inizio", v)} type="datetime-local" />
              <Field label="Fine Sospensione" value={d.sosta2Fine} onChange={(v) => u("sosta2Fine", v)} type="datetime-local" />
            </Row>
            <p className="text-xs text-white/60 mb-2 mt-3">Sosta 3</p>
            <Field label="Luogo" value={d.sosta3Luogo} onChange={(v) => u("sosta3Luogo", v)} />
            <Row>
              <Field label="Inizio Sospensione" value={d.sosta3Inizio} onChange={(v) => u("sosta3Inizio", v)} type="datetime-local" />
              <Field label="Fine Sospensione" value={d.sosta3Fine} onChange={(v) => u("sosta3Fine", v)} type="datetime-local" />
            </Row>
          </Section>

          <Section title="15. Secondo Destinatario" onClear={() => clearFields(["dest2Denominazione","dest2UnitaLocale","dest2CF","dest2Autorizzazione","dest2TipoAut","dest2DataAut","dest2Operazione","dest2CodiceOperazione"])}>
            <PresetAziendaSelector
              label="Anagrafica secondo destinatario"
              ruolo="DESTINATARIO"
              onSelectAzienda={(a) => {
                u("dest2Denominazione", a.nome);
                u("dest2UnitaLocale", a.indirizzo);
                u("dest2CF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => {
                u("dest2Autorizzazione", aut.numero);
                u("dest2TipoAut", aut.tipo);
                u("dest2DataAut", aut.data);
              }}
            />
            <Field label="Denominazione" value={d.dest2Denominazione} onChange={(v) => u("dest2Denominazione", v)} />
            <Field label="Unità Locale" value={d.dest2UnitaLocale} onChange={(v) => u("dest2UnitaLocale", v)} />
            <Field label="Codice Fiscale" value={d.dest2CF} onChange={(v) => u("dest2CF", v)} />
            <Row>
              <Field label="N° Autorizzazione" value={d.dest2Autorizzazione} onChange={(v) => u("dest2Autorizzazione", v)} />
              <Field label="Tipo Aut." value={d.dest2TipoAut} onChange={(v) => u("dest2TipoAut", v)} />
            </Row>
            <Field label="Data Autorizzazione" value={d.dest2DataAut} onChange={(v) => u("dest2DataAut", v)} type="date" />
            <Row>
              <div>
                <label className="text-[10px] text-white/80 font-mono uppercase tracking-wider mb-1 block">Operazione</label>
                <select value={d.dest2Operazione} onChange={(e) => u("dest2Operazione", e.target.value)} className="w-full bg-secondary/50 border border-border rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-1 focus:ring-primary">
                  <option value="R">Recupero (R)</option>
                  <option value="D">Smaltimento (D)</option>
                </select>
              </div>
              <Field label="Codice Operazione" value={d.dest2CodiceOperazione} onChange={(v) => u("dest2CodiceOperazione", v)} placeholder="es. R13" />
            </Row>
          </Section>

          <Section title="16-17. Annotazioni (continuazione)" onClear={() => clearFields(["annotazioniContinuazione"])}>
            <TextArea label="Annotazioni aggiuntive" value={d.annotazioniContinuazione} onChange={(v) => u("annotazioniContinuazione", v)} rows={4} />
          </Section>
        </div>
      )}

      {/* ═══════ PAGINA 3 - INTERMODALE ═══════ */}
      {activeTab === 2 && (
        <div className="space-y-3">
          <Section title="Intermodale Terrestre" defaultOpen onClear={() => clearFields(["interTerrDenominazione","interTerrCF","interTerrAlbo","interTerrConducente","interTerrTarga","interTerrRimorchio"])}>
            <PresetAziendaSelector
              label="Anagrafica vettore terrestre"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("interTerrDenominazione", a.nome);
                u("interTerrCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={(aut) => u("interTerrAlbo", aut.numero)}
              onSelectTarga={(t) => {
                u("interTerrTarga", t.targa);
                if (t.rimorchio) u("interTerrRimorchio", t.rimorchio);
                if (t.conducente) u("interTerrConducente", t.conducente);
              }}
              onSelectConducente={(c) => u("interTerrConducente", [c.cognome, c.nome].filter(Boolean).join(" "))}
            />
            <Field label="Denominazione" value={d.interTerrDenominazione} onChange={(v) => u("interTerrDenominazione", v)} />
            <Field label="Codice Fiscale" value={d.interTerrCF} onChange={(v) => u("interTerrCF", v)} />
            <Field label="N° Iscrizione Albo" value={d.interTerrAlbo} onChange={(v) => u("interTerrAlbo", v)} />
            <Field label="Conducente" value={d.interTerrConducente} onChange={(v) => u("interTerrConducente", v)} />
            <Row>
              <Field label="Targa Mezzo" value={d.interTerrTarga} onChange={(v) => u("interTerrTarga", v)} />
              <Field label="Targa Rimorchio" value={d.interTerrRimorchio} onChange={(v) => u("interTerrRimorchio", v)} />
            </Row>
          </Section>

          <Section title="Intermodale Ferroviario" onClear={() => clearFields(["interFerroDenominazione","interFerroIdTreno","interFerroCF","interFerroTratta","interFerroRid","interFerroStazionePartenza","interFerroStazioneArrivo","interFerroDataPartenza","interFerroDataArrivo"])}>
            <PresetAziendaSelector
              label="Anagrafica vettore ferroviario"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("interFerroDenominazione", a.nome);
                u("interFerroCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={() => undefined}
            />
            <Field label="Denominazione" value={d.interFerroDenominazione} onChange={(v) => u("interFerroDenominazione", v)} />
            <Field label="ID Treno" value={d.interFerroIdTreno} onChange={(v) => u("interFerroIdTreno", v)} />
            <Field label="Codice Fiscale" value={d.interFerroCF} onChange={(v) => u("interFerroCF", v)} />
            <Field label="Tratta" value={d.interFerroTratta} onChange={(v) => u("interFerroTratta", v)} />
            <Check label="RID (merci pericolose)" checked={d.interFerroRid} onChange={(v) => u("interFerroRid", v)} />
            <Row>
              <Field label="Stazione Partenza" value={d.interFerroStazionePartenza} onChange={(v) => u("interFerroStazionePartenza", v)} />
              <Field label="Stazione Arrivo" value={d.interFerroStazioneArrivo} onChange={(v) => u("interFerroStazioneArrivo", v)} />
            </Row>
            <Row>
              <Field label="Data Partenza" value={d.interFerroDataPartenza} onChange={(v) => u("interFerroDataPartenza", v)} type="date" />
              <Field label="Data Arrivo" value={d.interFerroDataArrivo} onChange={(v) => u("interFerroDataArrivo", v)} type="date" />
            </Row>
          </Section>

          <Section title="Intermodale Marittimo" onClear={() => clearFields(["interMareDenominazione","interMareIdNave","interMareCF","interMareImdg","interMarePortoPartenza","interMarePortoArrivo","interMareDataPartenza","interMareDataArrivo"])}>
            <PresetAziendaSelector
              label="Anagrafica vettore marittimo"
              ruolo="TRASPORTATORE"
              onSelectAzienda={(a) => {
                u("interMareDenominazione", a.nome);
                u("interMareCF", a.piva || a.cf);
              }}
              onSelectAutorizzazione={() => undefined}
            />
            <Field label="Denominazione" value={d.interMareDenominazione} onChange={(v) => u("interMareDenominazione", v)} />
            <Field label="ID Nave" value={d.interMareIdNave} onChange={(v) => u("interMareIdNave", v)} />
            <Field label="Codice Fiscale" value={d.interMareCF} onChange={(v) => u("interMareCF", v)} />
            <Check label="IMDG (merci pericolose)" checked={d.interMareImdg} onChange={(v) => u("interMareImdg", v)} />
            <Row>
              <Field label="Porto Partenza" value={d.interMarePortoPartenza} onChange={(v) => u("interMarePortoPartenza", v)} />
              <Field label="Porto Arrivo" value={d.interMarePortoArrivo} onChange={(v) => u("interMarePortoArrivo", v)} />
            </Row>
            <Row>
              <Field label="Data Partenza" value={d.interMareDataPartenza} onChange={(v) => u("interMareDataPartenza", v)} type="date" />
              <Field label="Data Arrivo" value={d.interMareDataArrivo} onChange={(v) => u("interMareDataArrivo", v)} type="date" />
            </Row>
          </Section>
        </div>
      )}

      {fatturaFrom && (
        <NuovaFatturaDialog
          tenantId={fatturaFrom.tenantId}
          preselectedRighe={fatturaFrom.righe}
          clienteId={fatturaFrom.clienteFallback?.id}
          clienteFallback={fatturaFrom.clienteFallback}
          onClose={() => setFatturaFrom(null)}
          onCreated={() => {
            setFatturaFrom(null);
            toast.success(`Fattura creata come ${fatturaFrom.emittente === "niyol" ? "NIYOL ETICONS LOGISTICA" : "MULTY PROGET"}`);
          }}
        />
      )}
    </div>
  );
}
