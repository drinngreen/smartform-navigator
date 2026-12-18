import { useMemo, useState } from "react";
import { useFormulariInTempoReale } from "@/hooks/useFormulariInTempoReale";
import { useSelezioneElenco } from "@/hooks/useSelezioneElenco";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { leggiPagineComplete } from "@/lib/leggiPagineComplete";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Eye, CheckCircle, Pencil, Plus, RefreshCw, Loader2, Search, Zap, Printer } from "lucide-react";
import { keepOpenOnDarkLemon } from "@/lib/dialogGuards";
import { resolveWorkflowStatus, hasRentriEmission } from "@/lib/firWorkflowStatus";
import { RENTRI_UNITA_LOCALI } from "@/lib/rentriVpsApi";
import { FirDettaglioLettura } from "@/components/fir/FirDettaglioLettura";
import { ConfermaFormularioRegistro } from "@/components/rentri/ConfermaFormularioRegistro";
import { MNFIRFormComplete } from "@/components/fir/MNFIRFormComplete";
import { NuovoFirCartaceoBox } from "@/components/fir/NuovoFirCartaceoBox";
import { pesoPartenzaLocale, pesoDestinoLocale, pesiDaRentri, normFirPesi, infoPesoDestino, statoFormularioMostrato, ETICHETTE_STATO_FORMULARIO } from "@/lib/pesiFormulario";
import { leggiTutteLePagineFormulari } from "@/lib/rentriFirIntermediario";

const MULTY_TENANT_ID = "77ec9a3d-602e-438f-97bf-1c69abd8f691";
const NIYOL_TENANT_ID = "819c783e-78dd-4080-8265-802e75b0d813";
const MULTY_CF = "12347770013";
const NIYOL_CF = "09879800010";

export type TipoFormulario = "multy-impianto" | "conto-proprio" | "multy-trasporto-niyol" | "niyol";

const TIPI: Record<TipoFormulario, { label: string; cls: string }> = {
  "multy-impianto": { label: "Multy Impianto", cls: "border-emerald-500/40 text-emerald-300" },
  "conto-proprio": { label: "Conto proprio Multy", cls: "border-lime-500/40 text-lime-300" },
  "multy-trasporto-niyol": { label: "Multy · trasporto Niyol", cls: "border-sky-500/40 text-sky-300" },
  niyol: { label: "Niyol", cls: "border-cyan-500/40 text-cyan-300" },
};

const cf = (v: unknown) => String(v ?? "").replace(/\s+/g, "").toUpperCase();
const first = (...v: unknown[]) => v.find((x) => x !== null && x !== undefined && String(x).trim() !== "");

/** Classifica un formulario in base al tenant e al codice fiscale del trasportatore. */
export function classificaFormulario(form: any): TipoFormulario {
  if (form.tenant_id === NIYOL_TENANT_ID) return "niyol";
  const tr = cf(first(form.trasportatore_codice_fiscale, form.form_data?.trasportatore_codice_fiscale));
  if (tr === MULTY_CF) return "conto-proprio";
  if (tr === NIYOL_CF) return "multy-trasporto-niyol";
  return "multy-impianto";
}

const tenantDi = (t: TipoFormulario) => (t === "niyol" ? NIYOL_TENANT_ID : MULTY_TENANT_ID);
const contestoDi = (t: TipoFormulario) => (t === "niyol" ? "niyol" : "multyproget");

const fmtData = (v: unknown) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "—";
};

const fmtKg = (n: number | null) => (n == null ? "—" : `${n.toLocaleString("it-IT", { maximumFractionDigits: 2 })} kg`);
const ETICHETTE: Record<string, string> = ETICHETTE_STATO_FORMULARIO;

// Lettura storica RENTRI tenuta nel browser: evita di rifare centinaia di chiamate a ogni apertura.
const STORICO_RENTRI_CHIAVE = "vista-veloce-rentri-storico-v1";
export const STORICO_RENTRI_VALIDITA_MS = 6 * 60 * 60 * 1000;
function leggiStoricoSalvato<T>(): { dati: Map<string, T>; lettoIl: number } | undefined {
  try {
    const raw = JSON.parse(localStorage.getItem(STORICO_RENTRI_CHIAVE) || "null");
    if (!raw || !Array.isArray(raw.righe) || typeof raw.lettoIl !== "number") return undefined;
    if (Date.now() - raw.lettoIl > STORICO_RENTRI_VALIDITA_MS) return undefined;
    return { dati: new Map<string, T>(raw.righe), lettoIl: raw.lettoIl };
  } catch { return undefined; }
}
function salvaStorico(m: Map<string, unknown>) {
  try { localStorage.setItem(STORICO_RENTRI_CHIAVE, JSON.stringify({ lettoIl: Date.now(), righe: [...m] })); } catch { /* spazio pieno: si rilegge */ }
}

export function DevVistaVeloceModule() {
  const selezione = useSelezioneElenco();
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState<"tutti" | TipoFormulario>("tutti");
  const [search, setSearch] = useState("");
  const [aperto, setAperto] = useState<{ form: any; modo: "vedi" | "conferma" | "modifica" } | null>(null);
  const [nuovo, setNuovo] = useState<{ tipo: TipoFormulario; formato: "digitale" | "cartaceo" } | null>(null);
  const [tipoNuovo, setTipoNuovo] = useState<TipoFormulario>("multy-impianto");
  const [formatoNuovo, setFormatoNuovo] = useState<"digitale" | "cartaceo">("digitale");

  // L'elenco si rilegge da solo ogni minuto: più uffici lavorano insieme e i
  // formulari creati o inviati da un altro PC devono comparire senza ricaricare.
  const { data: forms = [], isLoading, refetch, isFetching, error: formsErr } = useQuery({
    queryKey: ["vista-veloce-formulari"],
    refetchInterval: 60_000,
    refetchIntervalInBackground: true,
    queryFn: async () => {
      const load = async (tid: string) => {
        const { data, error } = await supabase.functions.invoke("admin-user-manage", { body: { action: "list_fir_forms", tenant_id: tid } });
        if (error) throw error;
        if (data?.error) throw new Error(data.error);
        return (data.forms || []).map((f: any) => ({ ...f, tenant_id: f.tenant_id || tid }));
      };
      const [m, n] = await Promise.all([load(MULTY_TENANT_ID), load(NIYOL_TENANT_ID)]);
      const seen = new Set<string>();
      return [...m, ...n].filter((f) => (seen.has(f.id) ? false : (seen.add(f.id), true)));
    },
  });

  // Kg a destino già scritti nel registro (sola lettura) + formulari già presenti.
  const { data: pesiRegistro = { pesi: new Map<string, number>(), chiavi: new Set<string>() } } = useQuery({
    queryKey: ["vista-veloce-pesi-registro"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const m = new Map<string, number>();
      const chiavi = new Set<string>();
      for (const tid of [MULTY_TENANT_ID, NIYOL_TENANT_ID]) {
        const data = await leggiPagineComplete<any>((da, a) => supabase.from("registro_generale")
          .select("id,numero_formulario,peso_destino,quantita")
          .eq("tenant_id", tid).not("numero_formulario", "is", null).order("id").range(da, a));
        for (const r of data) {
          const k = normFirPesi(r.numero_formulario);
          if (!k) continue;
          chiavi.add(k);
          const n = Number(r.peso_destino ?? r.quantita);
          if (n > 0 && !m.has(k)) m.set(k, n);
        }
      }
      return { pesi: m, chiavi };
    },
  });

  // Pesi e stato letti dal RENTRI, solo lettura, nessuna scrittura.
  // Due letture per società: quella del soggetto (FIR come intermediario) e quella
  // dell'unità locale (FIR emessi dall'impianto/conto proprio). La sola lettura del
  // soggetto NON restituisce i FIR dell'unità locale (verificato sul RENTRI il 17/12/2026):
  // per questo formulari già partiti o accettati comparivano come «Bozza / non inviato».
  type PesoRentri = { partenza: number | null; destino: number | null; stato: string | null };
  const leggiRentri = async (dal: string, automatica = false) => {
    const m = new Map<string, PesoRentri>();
    const letture = await Promise.all(
      ([["multy", MULTY_CF], ["niyol", NIYOL_CF]] as const).flatMap(([cliente, cfSogg]) => [
        leggiTutteLePagineFormulari(cliente, `/formulari/v1.0?identificativo_soggetto=${cfSogg}&num_iscr_sito=${RENTRI_UNITA_LOCALI[cliente]}`, dal, undefined, { background: automatica }),
        leggiTutteLePagineFormulari(cliente, `/formulari/v1.0?identificativo_soggetto=${cfSogg}`, dal, undefined, { background: automatica }),
      ]),
    );
    if (letture.every((l) => !l.response?.success)) throw new Error(letture[0]?.response?.userMessage || letture[0]?.response?.error || "RENTRI non raggiungibile");
    for (const { items } of letture) {
      for (const it of items) {
        const p = pesiDaRentri(it);
        if (!p.numero) continue;
        const old = m.get(p.numero);
        m.set(p.numero, {
          partenza: old?.partenza ?? p.partenza,
          destino: old?.destino ?? p.destino,
          stato: p.destino != null ? p.stato : old?.stato ?? p.stato,
        });
      }
    }
    return m;
  };
  // Lettura completa (dal 01/09): costa centinaia di chiamate al RENTRI, quindi si fa
  // al massimo una volta ogni 6 ore per PC (risultato tenuto nel browser) o con «Rileggi».
  // Il 17/12/2026 la rilettura a ogni apertura ha fatto rispondere il RENTRI «troppe richieste» (429).
  const storicoSalvato = useMemo(() => leggiStoricoSalvato<PesoRentri>(), []);
  const { data: pesiRentriStorico = new Map<string, PesoRentri>(), isFetching: rentriFetching, refetch: rileggiStorico, error: rentriErr, isFetched: rentriFetched } = useQuery({
    queryKey: ["vista-veloce-pesi-rentri"],
    staleTime: STORICO_RENTRI_VALIDITA_MS,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    initialData: storicoSalvato?.dati,
    initialDataUpdatedAt: storicoSalvato?.lettoIl,
    queryFn: async () => { const m = await leggiRentri("2026-09-01"); salvaStorico(m); return m; },
  });
  // Ultimi 7 giorni riletti da soli ogni 15 minuti, solo con la pagina in primo piano:
  // lo stato (partito, accettato) resta allineato fra gli uffici con poche chiamate.
  const { data: pesiRentriRecenti = new Map<string, PesoRentri>(), refetch: rileggiRecenti } = useQuery({
    queryKey: ["vista-veloce-pesi-rentri-recenti"],
    staleTime: 14 * 60 * 1000,
    gcTime: 60 * 60 * 1000,
    refetchInterval: 15 * 60 * 1000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    queryFn: () => leggiRentri(new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10), true),
  });
  const pesiRentri = useMemo(() => new Map<string, PesoRentri>([...pesiRentriStorico, ...pesiRentriRecenti]), [pesiRentriStorico, pesiRentriRecenti]);
  // «Rileggi» è una richiesta manuale: stessa lettura, priorità normale.
  const rileggiRentri = () => { void rileggiStorico(); void qc.fetchQuery({ queryKey: ["vista-veloce-pesi-rentri-recenti"], queryFn: () => leggiRentri(new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10)), staleTime: 0 }); };

  // Ogni salvataggio fatto da un altro PC aggiorna subito l'elenco.
  useFormulariInTempoReale(() => { void qc.invalidateQueries({ queryKey: ["vista-veloce-formulari"] }); });

  const righe = useMemo(() => {
    const q = search.trim().toLowerCase();
    return forms
      .map((f: any) => {
        const fd = f.form_data || {};
        return {
          form: f,
          tipo: classificaFormulario(f),
          stato: statoFormularioMostrato({
            statoLocale: resolveWorkflowStatus(f.status, fd),
            registratoRentri: hasRentriEmission(fd),
            statoRentri: pesiRentri.get(normFirPesi(f.numero_fir))?.stato,
            inRentri: pesiRentri.has(normFirPesi(f.numero_fir)),
            rentriLetto: rentriFetched && !rentriErr,
          }) as string,
          cartaceo: fd.formato_fir === "cartaceo",
          cer: String(first(f.codice_eer, fd.cer, fd.codice_eer) ?? "—"),
          produttore: String(first(f.produttore_denominazione, fd.produttore_denominazione) ?? "—"),
          destinatario: String(first(f.destinatario_denominazione, fd.destinatario_denominazione) ?? "—"),
          ...(() => {
            const k = normFirPesi(f.numero_fir);
            const rr = pesiRentri.get(k);
            const pLoc = pesoPartenzaLocale(f);
            const dLoc = pesoDestinoLocale(f, pesiRegistro.pesi.get(k));
            return {
              // già confermato: il FIR è presente nel registro (carico/scarico registrato)
              confermato: !!k && pesiRegistro.chiavi.has(k),
              kgPartenza: rr?.partenza ?? pLoc,
              partenzaRentri: rr?.partenza != null,
              kgDestino: rr?.destino ?? dLoc,
              destinoRentri: rr?.destino != null,
              infoDestino: infoPesoDestino({
                pesoDestino: rr?.destino ?? dLoc,
                inRentri: rr != null,
                registratoRentri: hasRentriEmission(fd),
                statoRentri: rr?.stato,
                cartaceo: fd.formato_fir === "cartaceo",
                inRegistro: pesiRegistro.chiavi.has(k),
                rentriLetto: rentriFetched && !rentriErr,
              }),
            };
          })(),
          data: first(fd.data_emissione, f.data_partenza, fd.data_partenza, f.created_at),
        };
      })
      .filter((r) => filtro === "tutti" || r.tipo === filtro)
      .filter((r) => !q || [r.form.numero_fir, r.cer, r.produttore, r.destinatario, TIPI[r.tipo].label].join(" ").toLowerCase().includes(q))
      .sort((a, b) => String(b.data ?? "").localeCompare(String(a.data ?? "")));
  }, [forms, filtro, search, pesiRegistro, pesiRentri, rentriFetched, rentriErr]);

  const conteggi = useMemo(() => {
    const c: Record<string, number> = {};
    for (const f of forms) { const t = classificaFormulario(f); c[t] = (c[t] || 0) + 1; }
    return c;
  }, [forms]);

  const af = aperto?.form;
  const tipoAperto = af ? classificaFormulario(af) : null;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-primary/30 bg-card/60 p-4 space-y-3">
        <div className="flex items-center gap-2 text-primary"><Zap className="h-4 w-4" /><span className="font-semibold">Vista veloce formulari</span></div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground">Nuovo formulario per</span>
            <Select value={tipoNuovo} onValueChange={(v) => setTipoNuovo(v as TipoFormulario)}>
              <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                {(Object.keys(TIPI) as TipoFormulario[]).map((t) => <SelectItem key={t} value={t}>{TIPI[t].label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground">Formato</span>
            <Select value={formatoNuovo} onValueChange={(v) => setFormatoNuovo(v as any)}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="digitale">Digitale (RENTRI)</SelectItem>
                <SelectItem value="cartaceo">Cartaceo</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button className="gap-2" onClick={() => setNuovo({ tipo: tipoNuovo, formato: formatoNuovo })}><Plus className="h-4 w-4" /> Crea formulario</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={filtro === "tutti" ? "default" : "outline"} onClick={() => setFiltro("tutti")}>Tutti ({forms.length})</Button>
        {(Object.keys(TIPI) as TipoFormulario[]).map((t) => (
          <Button key={t} size="sm" variant={filtro === t ? "default" : "outline"} onClick={() => setFiltro(t)}>{TIPI[t].label} ({conteggi[t] || 0})</Button>
        ))}
        <div className="relative ml-auto">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 w-64" placeholder="Cerca FIR, CER, soggetto..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Button size="sm" variant="outline" className="gap-2" onClick={() => rileggiRentri()} disabled={rentriFetching}>
          {rentriFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Rileggi pesi dal RENTRI
        </Button>
        <Button size="icon" variant="outline" onClick={() => refetch()} aria-label="Aggiorna">{isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}</Button>
      </div>

      {rentriFetching && <p className="text-xs text-muted-foreground">Sto leggendo i pesi dal RENTRI…</p>}
      {rentriErr && <p className="text-xs text-destructive">Pesi RENTRI non letti: {(rentriErr as Error).message}. Sono mostrati i pesi salvati nel programma.</p>}
      <p className="text-xs text-muted-foreground">
        Se i kg a destino mancano: <strong>non inviato</strong> = bozza mai inviata al RENTRI, <strong>partenza da firmare</strong> = già inviato al RENTRI, manca la firma di partenza, <strong>non registrato</strong> = FIR cartaceo da scrivere nel registro, <strong>in arrivo</strong> = partito, il destinatario non ha ancora accettato, <strong>accettato in parte</strong> = il RENTRI riporta un'accettazione parziale, <strong>senza kg accettati</strong> = viaggio chiuso sul RENTRI senza peso comunicato, <strong>annullato</strong> = il RENTRI lo riporta annullato, <strong>nel registro, senza peso</strong> = già registrato ma i kg a destino non sono stati scritti, <strong>non verificato</strong> = il RENTRI non è ancora stato letto. Passa il mouse sulla scritta per il dettaglio.
      </p>
      <div className="overflow-x-auto rounded-xl border border-border/30">
        <table className="w-full text-sm">
          <thead className="bg-muted/30 text-xs uppercase text-muted-foreground">
            <tr>{["Tipo", "N. FIR", "Stato", "Data", "CER", "Produttore", "Destinatario", "Kg partenza", "Kg a destino", ""].map((h) => <th key={h} className="p-2 text-left">{h}</th>)}</tr>
          </thead>
          <tbody>
            {isLoading && <tr><td colSpan={10} className="p-6 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></td></tr>}
            {!isLoading && formsErr && <tr><td colSpan={10} className="p-6 text-center font-semibold text-destructive">Elenco formulari non caricato: {(formsErr as Error).message}. Premi Aggiorna per riprovare.</td></tr>}
            {!isLoading && !formsErr && righe.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-muted-foreground">Nessun formulario</td></tr>}
            {righe.map((r) => (
              <tr key={r.form.id} className={`cursor-pointer border-t border-border/10 ${r.confermato ? "bg-blue-500/15 hover:bg-blue-500/25 border-l-4 border-l-blue-400" : "hover:bg-muted/20"}`} {...selezione.propsVoce(String(r.form.id), () => setAperto({ form: r.form, modo: "vedi" }))}>
                <td className="p-2"><Badge variant="outline" className={TIPI[r.tipo].cls}>{TIPI[r.tipo].label}</Badge>{r.cartaceo && <Badge variant="outline" className="ml-1">Cartaceo</Badge>}</td>
                <td className="p-2 font-mono">{r.form.numero_fir || "—"}{r.confermato && <Badge className="ml-2 bg-blue-500/30 text-blue-100 border-blue-400/60 hover:bg-blue-500/30">Confermato</Badge>}</td>
                <td className="p-2"><Badge variant={r.stato === "chiuso" || r.stato === "accettato" ? "default" : "secondary"} className={r.stato === "bozza" ? "" : r.stato === "da_firmare" ? "bg-amber-500/25 text-amber-200" : r.stato === "in_viaggio" || r.stato === "inviato" ? "bg-cyan-500/25 text-cyan-200" : ""}>{ETICHETTE[r.stato] ?? r.stato}</Badge></td>
                <td className="p-2 text-xs">{fmtData(r.data)}</td>
                <td className="p-2 font-mono">{r.cer}</td>
                <td className="p-2">{r.produttore}</td>
                <td className="p-2">{r.destinatario}</td>
                <td className="p-2 font-mono whitespace-nowrap" title={r.partenzaRentri ? "Letto dal RENTRI" : "Salvato nel programma"}>{fmtKg(r.kgPartenza)}</td>
                <td className="p-2 font-mono whitespace-nowrap" title={r.kgDestino != null ? (r.destinoRentri ? "Accettati, letti dal RENTRI" : "Salvati nel programma o nel registro") : r.infoDestino.nota}>{r.kgDestino != null ? fmtKg(r.kgDestino) : <span className="text-muted-foreground">{r.infoDestino.testo}</span>}</td>
                <td className="p-2" onClick={(e) => e.stopPropagation()}>
                  <div className="flex justify-end gap-1">
                    <Button size="sm" variant="ghost" title="Vedi" onClick={() => setAperto({ form: r.form, modo: "vedi" })}><Eye className="h-4 w-4" /></Button>
                    <Button size="sm" variant="ghost" title={r.confermato ? "Già confermato nel registro" : "Conferma nel registro"} className={r.confermato ? "text-blue-300" : ""}
                      onClick={() => { if (r.confermato && !window.confirm(`Il formulario ${r.form.numero_fir} risulta GIÀ CONFERMATO nel registro. Aprire comunque la conferma?`)) return; setAperto({ form: r.form, modo: "conferma" }); }}><CheckCircle className="h-4 w-4" /></Button>
                    <Button size="sm" variant="ghost" title="Modifica" onClick={() => setAperto({ form: r.form, modo: "modifica" })}><Pencil className="h-4 w-4" /></Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={!!aperto} onOpenChange={(o) => { if (!o) { setAperto(null); refetch(); qc.invalidateQueries({ queryKey: ["vista-veloce-pesi-registro"] }); } }}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto" onPointerDownOutside={keepOpenOnDarkLemon} onInteractOutside={keepOpenOnDarkLemon} onFocusOutside={keepOpenOnDarkLemon}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              FIR {af?.numero_fir || "N/D"} {tipoAperto && <Badge variant="outline" className={TIPI[tipoAperto].cls}>{TIPI[tipoAperto].label}</Badge>}
            </DialogTitle>
          </DialogHeader>
          {af && tipoAperto && (
            <div className="space-y-4">
              <div className="flex gap-2">
                <Button size="sm" variant={aperto!.modo === "vedi" ? "default" : "outline"} onClick={() => setAperto({ form: af, modo: "vedi" })}><Eye className="h-4 w-4 mr-1" />Dettaglio</Button>
                <Button size="sm" variant={aperto!.modo === "conferma" ? "default" : "outline"} onClick={() => setAperto({ form: af, modo: "conferma" })}><CheckCircle className="h-4 w-4 mr-1" />Conferma registro</Button>
                <Button size="sm" variant={aperto!.modo === "modifica" ? "default" : "outline"} onClick={() => setAperto({ form: af, modo: "modifica" })}><Pencil className="h-4 w-4 mr-1" />Modifica</Button>
              </div>
              {aperto!.modo === "vedi" && <FirDettaglioLettura numeroFir={af.numero_fir} cliente={af.tenant_id === NIYOL_TENANT_ID ? "niyol" : "multy"} form={af} />}
              {aperto!.modo === "conferma" && (
                <ConfermaFormularioRegistro numeroFir={af.numero_fir} tenantId={tenantDi(tipoAperto)} cartaceo={af.form_data?.formato_fir === "cartaceo"} />
              )}
              {aperto!.modo === "modifica" && (
                <MNFIRFormComplete key={af.id} tenantId={tenantDi(tipoAperto)} mnContext={contestoDi(tipoAperto) as any} firFormId={af.id} draftData={af} enableFatturazione />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!nuovo} onOpenChange={(o) => { if (!o) { setNuovo(null); refetch(); } }}>
        <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto" onPointerDownOutside={keepOpenOnDarkLemon} onInteractOutside={keepOpenOnDarkLemon} onFocusOutside={keepOpenOnDarkLemon}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {nuovo?.formato === "cartaceo" ? <Printer className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              Nuovo formulario {nuovo?.formato} — {nuovo && TIPI[nuovo.tipo].label}
            </DialogTitle>
          </DialogHeader>
          {nuovo && (nuovo.formato === "cartaceo"
            ? <NuovoFirCartaceoBox tenantId={tenantDi(nuovo.tipo)} mnContext={contestoDi(nuovo.tipo) as "multyproget" | "niyol"} />
            : <MNFIRFormComplete key={`${nuovo.tipo}-new`} tenantId={tenantDi(nuovo.tipo)} mnContext={contestoDi(nuovo.tipo) as any} enableFatturazione creationMode />)}
        </DialogContent>
      </Dialog>
    </div>
  );
}
