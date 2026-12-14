import { useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Search, Loader2, FileSpreadsheet, Printer, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { elencoFirIntermediario, type FirIntermediarioRow } from "@/lib/rentriFirIntermediario";
import { dettaglioFormularioRentri, RENTRI_CF_SOGGETTO, rentriConfigKey, type RentriCliente } from "@/lib/rentriVpsApi";
import { ruoliFormulario, statoFormulario } from "@/lib/rentriFirView";
import { exportToExcel, exportToPdf } from "@/lib/exportUtils";
import { toast } from "sonner";
import { useSelezioneElenco } from "@/hooks/useSelezioneElenco";
import { valutaFirPerGiacenze, leggiStatoRegistro, registraFirInGiacenze, normFir, valutaFirPerRegistroNiyol, leggiStatoRegistroNiyol, registraFirInRegistroNiyol, verificaCantierePrimaDiRegistrare, type FirGiacenzaCandidato, type StatoRegistro } from "@/lib/rentriFirGiacenze";

const fmtKg = (n: number) => n.toLocaleString("it-IT", { maximumFractionDigits: 2 });

export function RentriFormulariPanel({ cliente }: { cliente: RentriCliente }) {
  const cf = RENTRI_CF_SOGGETTO[rentriConfigKey(cliente)];
  const selezione = useSelezioneElenco();
  const [rows, setRows] = useState<FirIntermediarioRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [role, setRole] = useState("Tutti");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [readAt, setReadAt] = useState("");
  const [detail, setDetail] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const isMultyAz = rentriConfigKey(cliente) === "multy";
  const isNiyol = rentriConfigKey(cliente) === "niyol";
  const isMulty = isMultyAz || isNiyol; // entrambe possono registrare; solo Multy muove le giacenze
  // Multyproget: i FIR del blocco FRVKM (dipendenti) trasportati da Multy sono conto proprio
  const ruoli = (r: FirIntermediarioRow) => ruoliFormulario(r, cf, isMultyAz ? "FRVKM" : undefined);
  const valuta = isNiyol ? valutaFirPerRegistroNiyol : valutaFirPerGiacenze;
  const leggiStato = isNiyol ? leggiStatoRegistroNiyol : leggiStatoRegistro;
  const registraUno = isNiyol ? registraFirInRegistroNiyol : registraFirInGiacenze;
  const [statoReg, setStatoReg] = useState<Map<string, StatoRegistro>>(new Map());
  const [regBusy, setRegBusy] = useState<string | null>(null);
  const candidati = useMemo(() => {
    const m = new Map<string, FirGiacenzaCandidato>();
    if (!isMulty) return m;
    for (const r of rows ?? []) { const c = valuta(r.raw as Record<string, any>); if (c) m.set(normFir(c.numero_fir), c); }
    return m;
  }, [rows, isMulty, isNiyol]);
  const daRegistrare = useMemo(() => [...candidati.values()].filter((c) => c.idoneo && !statoReg.get(normFir(c.numero_fir))?.registrato), [candidati, statoReg]);
  const registra = async (lista: FirGiacenzaCandidato[]) => {
    if (!lista.length) return;
        if (isNiyol && !window.confirm(`Registro ${lista.length} formulari (${fmtKg(lista.reduce((t, c) => t + c.kg_accettati, 0))} kg accettati). Confermi?`)) return;
    setRegBusy(lista.length === 1 ? lista[0].numero_fir : "tutti");
    let ok = 0; const errori: string[] = [];
    for (const c0 of lista) {
      try {
        if (isNiyol) await registraUno(c0, statoReg.get(normFir(c0.numero_fir)));
        else {
          const { data, error } = await supabase.functions.invoke("rentri-fir-auto", { body: { scan: false, numero_fir: c0.numero_fir } });
          if (error || !data?.success) throw new Error(data?.error || "Controllo automatico non riuscito");
          if (data.risultati?.[0]?.stato !== "registrato") throw new Error(data.risultati?.[0]?.motivo || "Chiusura RENTRI non verificata");
        }
        ok++;
      }
      catch (e) { errori.push(`${c0.numero_fir}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    try { setStatoReg(await leggiStato([...candidati.values()].map((c) => c.numero_fir))); } catch { /* lettura stato */ }
    setRegBusy(null);
    if (ok) toast.success(`${ok} formulari registrati`);
    if (errori.length) toast.error(errori.join("\n"));
  };
  const visible = useMemo(() => (rows ?? []).filter((r) => {
    const text = [r.numeroFir, r.produttore, r.destinatario, r.trasportatore, r.intermediario, r.eer].join(" ").toLowerCase();
    return text.replace(/\s/g, "").includes(query.toLowerCase().replace(/\s/g, "")) && (role === "Tutti" || ruoli(r).includes(role as ReturnType<typeof ruoliFormulario>[number])) && (!from || !r.data || r.data.slice(0, 10) >= from) && (!to || !r.data || r.data.slice(0, 10) <= to);
  })
    // Dal più recente al meno recente; a parità di data, numero FIR decrescente; senza data in fondo
    .sort((a, b) => {
      const da = String(a.data || ""), db = String(b.data || "");
      if (!da !== !db) return da ? -1 : 1;
      return db.localeCompare(da) || String(b.numeroFir || "").localeCompare(String(a.numeroFir || ""), "it", { numeric: true });
    }), [rows, query, role, from, to, cf, isMultyAz]);
  const load = async () => {
    const id = ++request.current;
    setLoading(true); setError(null); setDetail(null); setRows(null);
    try {
      const result = await elencoFirIntermediario(cliente, { dataDa: from || undefined, dataA: to || undefined });
      if (id !== request.current) return;
      if (!result.response.success) throw new Error(result.response.userMessage || result.response.error || "Lettura RENTRI non riuscita");
      setRows(result.righe); setReadAt(new Date().toLocaleString("it-IT"));
      if (isMulty) {
        const numeri = result.righe.map((r) => r.numeroFir).filter(Boolean);
        try { const st = await leggiStato(numeri); if (id === request.current) setStatoReg(st); } catch { /* stato registro non letto */ }
      }
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (id === request.current) setLoading(false); }
  };
  const readDetail = async (r: FirIntermediarioRow) => {
    setBusy(true); setError(null); setDetail(null);
    try {
      const res = await dettaglioFormularioRentri(cliente, r.numeroFir);
      if (!res.success) throw new Error(res.userMessage || res.error || "Dettaglio non disponibile");
      setDetail(res.data);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const exportRows = visible.map((r) => ({ ...r, ruoli: ruoli(r).join(", "), stato: r.stato || "—" }));
  const cols = [{ header: "FIR", key: "numeroFir", width: 20 }, { header: "Emissione", key: "data", width: 14 }, { header: "Ruoli società", key: "ruoli", width: 24 }, { header: "Produttore", key: "produttore", width: 28 }, { header: "Destinatario", key: "destinatario", width: 28 }, { header: "Trasportatore", key: "trasportatore", width: 28 }, { header: "Intermediario", key: "intermediario", width: 28 }, { header: "EER", key: "eer", width: 10 }, { header: "Quantità elenco", key: "quantitaKg", width: 15 }, { header: "Stato RENTRI", key: "stato", width: 28 }];
  return <section className="space-y-4" aria-label="Tutti i formulari RENTRI">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-display text-lg">Formulari RENTRI — {cliente === "niyol" ? "Niyol" : "Multyproget"}</h2><Button onClick={() => void load()} disabled={loading}>{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Leggi formulari dal RENTRI</Button></div>
    <div className="flex flex-wrap gap-3 items-end">
      <label className="text-xs text-muted-foreground">Cerca FIR o soggetto<Input className="mt-1 w-56" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      <label className="text-xs text-muted-foreground">Ruolo della società<select className="mt-1 block rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground" value={role} onChange={(e) => setRole(e.target.value)}>{["Tutti", "Produttore", "Destinatario", "Trasportatore", ...(isMultyAz ? ["Conto proprio"] : []), "Intermediario"].map((v) => <option key={v}>{v}</option>)}</select></label>
      <label className="text-xs text-muted-foreground">Emissione dal<Input className="mt-1" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="text-xs text-muted-foreground">Al<Input className="mt-1" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {false && <p role="status" className="text-sm text-muted-foreground">L’elenco restituito raggiunge 100 formulari: la completezza oltre questa soglia non è verificata. Le quantità dell’elenco non attestano il peso accettato.</p>}
    {rows !== null && <><div className="flex flex-wrap items-center gap-3 text-sm"><span>{visible.length} formulari su {rows.length} restituiti dal RENTRI</span><span className="text-xs text-muted-foreground">Letti il {readAt}</span><div className="ml-auto flex gap-2">{isMulty && <Button size="sm" disabled={!daRegistrare.length || !!regBusy} onClick={() => void registra(daRegistrare)}>{regBusy === "tutti" ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />}Registra tutti i non registrati ({daRegistrare.length})</Button>}<Button size="sm" variant="outline" disabled={!visible.length} onClick={() => exportToExcel(exportRows, cols, "formulari-rentri", "Formulari")}><FileSpreadsheet className="h-4 w-4" />Excel</Button><Button size="sm" variant="outline" disabled={!visible.length} onClick={() => exportToPdf(exportRows, cols, "formulari-rentri", `Formulari RENTRI — ${cliente} — ${readAt}`)}><Printer className="h-4 w-4" />PDF</Button></div></div>
      <div className="overflow-auto max-h-[600px] border border-border rounded-md"><table className="w-full text-xs"><thead className="bg-secondary sticky top-0"><tr>{["Formulario", "Emissione", "Ruoli società", "Produttore → Destinatario", "Trasportatore", "Intermediario", "EER", "Quantità elenco", "Stato RENTRI", ...(isMulty ? ["Registro"] : []), ""].map((h) => <th key={h} className="text-left px-3 py-3 whitespace-nowrap">{h}</th>)}</tr></thead><tbody>{visible.map((r, i) => <tr key={`${r.numeroFir}-${i}`} className="border-t border-border cursor-pointer hover:bg-muted/20" {...selezione.propsVoce(`${r.numeroFir}-${i}`, () => { if (!busy) void readDetail(r); })}><td className="px-3 py-2 font-mono whitespace-nowrap">{r.numeroFir}</td><td className="px-3 py-2 whitespace-nowrap">{r.data?.slice(0, 10) || "—"}</td><td className="px-3 py-2">{ruoli(r).join(", ") || "Non indicato"}</td><td className="px-3 py-2 min-w-48">{r.produttore || "—"} → {r.destinatario || "—"}</td><td className="px-3 py-2">{r.trasportatore || "—"}</td><td className="px-3 py-2">{r.intermediario || "—"}</td><td className="px-3 py-2">{r.eer || "—"}</td><td className="px-3 py-2 text-right">{r.quantitaKg?.toLocaleString("it-IT") ?? "—"}</td><td className="px-3 py-2"><span>{statoFormulario(r.stato)}</span><span className="block text-muted-foreground">{r.stato}</span></td>{isMulty && <td className="px-3 py-2 min-w-44">{(() => { const c = candidati.get(normFir(r.numeroFir)); const st = statoReg.get(normFir(r.numeroFir)); if (!c) return <span className="text-muted-foreground">—</span>; if (st?.registrato) return <span className="font-semibold">Registrato</span>; if (!c.idoneo) return <span className="text-muted-foreground">{c.motivo}</span>; return <Button size="sm" disabled={!!regBusy} onClick={() => void registra([c])}>{regBusy === c.numero_fir ? <Loader2 className="h-3 w-3 animate-spin" /> : null}Registra {c.segno === "CARICO" ? "carico" : "scarico"} {fmtKg(c.kg_accettati)} kg</Button>; })()}</td>}<td className="px-3 py-2"><Button size="sm" variant="outline" disabled={busy} onClick={() => void readDetail(r)}>Dettaglio RENTRI</Button></td></tr>)}{!visible.length && <tr><td colSpan={isMulty ? 11 : 10} className="p-6 text-center text-muted-foreground">Nessun formulario in questa selezione.</td></tr>}</tbody></table></div></>}
    {detail !== null && <div className="border-t border-border pt-4"><div className="flex justify-between items-center"><h3 className="font-semibold">Dettaglio riletto dal RENTRI</h3><Button size="sm" variant="ghost" onClick={() => setDetail(null)}>Chiudi</Button></div><pre className="overflow-auto max-h-96 text-xs mt-3">{JSON.stringify(detail, null, 2)}</pre></div>}
  </section>;
}