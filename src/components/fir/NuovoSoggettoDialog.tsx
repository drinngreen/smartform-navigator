import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { autoValidateByLabel } from "@/lib/fieldValidation";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { CATEGORIE_SOGGETTO, upsertSoggetto, type SoggettoResult } from "@/lib/anagraficaSync";
import { supabase } from "@/lib/supabaseClient";
import { chiaveFiscale, chiaveNome, completezza, giaPresenti, type Ditta } from "@/lib/ditteDoppioni";
import { registraDettagliSoggetto } from "@/lib/anagraficaAutoRegistrazione";
import { TIPI_AUTORIZZAZIONE_UFFICIALI } from "@/data/tipiAutorizzazione";

export interface NuovoSoggettoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId: string;
  /** Categoria proposta in base alla sezione del formulario */
  categoriaIniziale?: string;
  /** Denominazione già digitata nel campo di ricerca */
  denominazioneIniziale?: string;
  /** Ritorna il soggetto creato: la sezione del formulario si autocompila */
  onCreated?: (
    soggetto: SoggettoResult & {
      ragioneSociale: string;
      indirizzoCompleto: string;
      codiceFiscale: string;
      partitaIva: string;
      autorizzazioni: string;
      tipoAutorizzazione: string;
      dataAutorizzazione: string;
      cantiere: { denominazione: string; indirizzo: string; comune: string; provincia: string; cap: string } | null;
    },
  ) => void;
}

const EMPTY = {
  ragioneSociale: "",
  codiceFiscale: "",
  partitaIva: "",
  indirizzo: "",
  cap: "",
  comune: "",
  provincia: "",
  telefono: "",
  cellulare: "",
  email: "",
  pec: "",
  codiceSdi: "",
  autorizzazioni: "",
  tipoAutorizzazione: "",
  dataAutorizzazione: "",
  cantiereIndirizzo: "",
  cantiereComune: "",
  cantiereProvincia: "",
  cantiereCAP: "",
  note: "",
};

/**
 * Inserimento di un nuovo soggetto direttamente dal formulario.
 * Il soggetto finisce automaticamente in anagrafica aziende (tendine) e in rubrica contatti.
 */
export function NuovoSoggettoDialog({
  open,
  onOpenChange,
  tenantId,
  categoriaIniziale = "CLIENTE",
  denominazioneIniziale = "",
  onCreated,
}: NuovoSoggettoDialogProps) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ ...EMPTY, ragioneSociale: denominazioneIniziale });
  const [categoria, setCategoria] = useState(categoriaIniziale.toUpperCase());
  const [saving, setSaving] = useState(false);
  // the same company may already be in the archive under another spelling: say so before creating a duplicate
  const [simili, setSimili] = useState<Ditta[] | null>(null);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((p) => ({ ...p, [k]: v }));

  const handleSave = async (forza = false) => {
    if (!form.ragioneSociale.trim()) {
      toast.error("La denominazione è obbligatoria");
      return;
    }
    if (!form.cantiereIndirizzo.trim() && [form.cantiereComune, form.cantiereProvincia, form.cantiereCAP].some((v) => v.trim())) {
      toast.error("Scrivi l'indirizzo del cantiere");
      return;
    }
    if (!form.autorizzazioni.trim() && (form.tipoAutorizzazione || form.dataAutorizzazione)) {
      toast.error("Scrivi il numero dell'autorizzazione");
      return;
    }
    if (!forza) {
      const nuova: Ditta = { id: "", ragione_sociale: form.ragioneSociale, partita_iva: form.partitaIva, codice_fiscale: form.codiceFiscale };
      const f = chiaveFiscale(nuova).replace(/[^A-Z0-9]/g, ""); const parola = chiaveNome(form.ragioneSociale).slice(0, 5); const w = (form.ragioneSociale.trim().split(/\s+/)[0] || "").replace(/[^\p{L}\p{N}]/gu, "");
      let q = (supabase as any).from("anagrafica_aziende_mp").select("id,ragione_sociale,partita_iva,codice_fiscale,indirizzo,citta,provincia,cap,email,pec,telefono,codice_destinatario,attivo").eq("tenant_id", tenantId).eq("attivo", true).limit(60);
      q = f.length >= 8 ? q.or(`partita_iva.ilike.%${f}%,codice_fiscale.ilike.%${f}%,ragione_sociale.ilike.%${w}%`) : q.ilike("ragione_sociale", `%${w}%`);
      const { data } = await q; const g = giaPresenti(nuova, (data || []) as Ditta[]);
      if (g.length && parola) { setSimili(g); return; }
    }
    setSimili(null);
    setSaving(true);
    try {
      const res = await upsertSoggetto({
        tenantId,
        ragioneSociale: form.ragioneSociale.trim(),
        codiceFiscale: form.codiceFiscale.trim(),
        partitaIva: form.partitaIva.trim(),
        indirizzo: form.indirizzo.trim(),
        comune: form.comune.trim(),
        provincia: form.provincia.trim(),
        cap: form.cap.trim(),
        telefono: form.telefono.trim(),
        cellulare: form.cellulare.trim(),
        email: form.email.trim(),
        pec: form.pec.trim(),
        codiceSdi: form.codiceSdi.trim(),
        categoria,
        autorizzazioni: form.autorizzazioni.trim(),
        note: form.note.trim(),
      });
      const cantiere = form.cantiereIndirizzo.trim() ? {
        denominazione: [form.cantiereIndirizzo.trim(), form.cantiereComune.trim()].filter(Boolean).join(", "),
        indirizzo: form.cantiereIndirizzo.trim(), comune: form.cantiereComune.trim(),
        provincia: form.cantiereProvincia.trim().toUpperCase(), cap: form.cantiereCAP.trim(),
      } : null;
      await registraDettagliSoggetto({ id: res.azienda_id, ragione_sociale: form.ragioneSociale.trim() }, tenantId, {
        cantiere: cantiere ?? undefined,
        autorizzazione: form.autorizzazioni.trim() ? {
          numero: form.autorizzazioni.trim(), tipo: form.tipoAutorizzazione,
          data: form.dataAutorizzazione, ruolo: (["PRODUTTORE", "DESTINATARIO", "TRASPORTATORE", "INTERMEDIARIO"].includes(categoria) ? categoria : "DESTINATARIO") as any,
        } : undefined,
      });
      const indirizzoCompleto = [
        form.indirizzo.trim(),
        [form.cap.trim(), form.comune.trim(), form.provincia.trim() ? `(${form.provincia.trim()})` : ""]
          .filter(Boolean)
          .join(" "),
      ]
        .filter(Boolean)
        .join(" - ");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["rubrica_contatti"] }),
        queryClient.invalidateQueries({ queryKey: ["anagrafica-aziende-mp"] }),
      ]);
      toast.success("Soggetto salvato in anagrafica e in rubrica");
      onCreated?.({
        ...res,
        ragioneSociale: form.ragioneSociale.trim(),
        indirizzoCompleto,
        codiceFiscale: form.codiceFiscale.trim(),
        partitaIva: form.partitaIva.trim(),
        autorizzazioni: form.autorizzazioni.trim(),
        tipoAutorizzazione: form.tipoAutorizzazione,
        dataAutorizzazione: form.dataAutorizzazione,
        cantiere,
      });
      onOpenChange(false);
      setForm({ ...EMPTY });
    } catch (e: any) {
      toast.error("Errore salvataggio: " + (e?.message || e));
    } finally {
      setSaving(false);
    }
  };

  const f = (key: keyof typeof EMPTY, label: string) => {
    const error = autoValidateByLabel(label, String(form[key] ?? ""));
    return (
      <div className="space-y-1" key={key}>
        <Label className={`text-xs ${error ? "text-destructive" : "text-muted-foreground"}`}>{label}</Label>
        <Input
          aria-label={label}
          value={form[key]}
          onChange={(e) => set(key, e.target.value)}
          aria-invalid={error ? true : undefined}
          className={`h-8 text-sm ${error ? "border-destructive focus-visible:ring-destructive" : ""}`}
        />
        {error && <p className="text-[11px] text-destructive">⚠ {error}</p>}
      </div>
    );
  };

  const hasErrors = Object.entries(form).some(([k, v]) => {
    const labels: Record<string, string> = {
      codiceFiscale: "Codice Fiscale", partitaIva: "Partita IVA", cap: "CAP", provincia: "Provincia",
      cantiereCAP: "CAP", cantiereProvincia: "Provincia",
      telefono: "Telefono", cellulare: "Cellulare", email: "Email", pec: "PEC", codiceSdi: "Codice SDI",
    };
    return labels[k] ? !!autoValidateByLabel(labels[k], String(v ?? "")) : false;
  });


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto bg-card border-border">
        <DialogHeader>
          <DialogTitle>Nuovo soggetto in anagrafica</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">
          Il soggetto viene salvato in anagrafica (tendine dei formulari) e in rubrica contatti, e compila subito questa
          sezione del formulario.
        </p>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Tipo soggetto</Label>
          <select
            value={categoria}
            onChange={(e) => setCategoria(e.target.value)}
            className="w-full h-8 rounded-md border border-input bg-background px-2 text-sm"
          >
            {CATEGORIE_SOGGETTO.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          {f("ragioneSociale", "Denominazione *")}
          {f("codiceFiscale", "Codice Fiscale")}
          {f("partitaIva", "Partita IVA")}
          {f("indirizzo", "Indirizzo")}
          {f("cap", "CAP")}
          {f("comune", "Comune")}
          {f("provincia", "Provincia")}
          {f("telefono", "Telefono")}
          {f("cellulare", "Cellulare")}
          {f("email", "Email")}
          {f("pec", "PEC")}
          {f("codiceSdi", "Codice SDI (fatturazione)")}
        </div>
        {f("autorizzazioni", "Autorizzazioni")}
        <div className="space-y-1">
          <Label htmlFor="nuovo-tipo-autorizzazione" className="text-xs">Tipo di autorizzazione</Label>
          <select id="nuovo-tipo-autorizzazione" value={form.tipoAutorizzazione} onChange={(e) => set("tipoAutorizzazione", e.target.value)} className="w-full h-8 rounded-md border border-input bg-background px-2 text-sm">
            <option value="">-- Tipo di autorizzazione --</option>
            {TIPI_AUTORIZZAZIONE_UFFICIALI.map((t) => <option key={t.codice} value={t.testo}>{t.breve}</option>)}
          </select>
        </div>
        <div className="space-y-1"><Label htmlFor="nuovo-data-autorizzazione" className="text-xs">Data di autorizzazione</Label><Input id="nuovo-data-autorizzazione" type="date" value={form.dataAutorizzazione} onChange={(e) => set("dataAutorizzazione", e.target.value)} /></div>
        <div className="space-y-2 border-t pt-3">
          <h3 className="text-sm font-semibold">Cantiere / luogo di produzione</h3>
          <div className="grid grid-cols-2 gap-3">
            {f("cantiereIndirizzo", "Indirizzo cantiere")}
            {f("cantiereComune", "Comune cantiere")}
            {f("cantiereProvincia", "Provincia cantiere")}
            {f("cantiereCAP", "CAP cantiere")}
          </div>
        </div>
        {f("note", "Note")}
        {simili && simili.length > 0 && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm space-y-1">
            <p className="font-medium text-amber-200">Questa ditta sembra già in archivio: sceglila dalla tendina «Preset» del formulario invece di crearne un doppione.</p>
            {simili.map((x) => <p key={x.id} className="text-xs">{x.ragione_sociale} · {[x.partita_iva || x.codice_fiscale, x.citta].filter(Boolean).join(" · ")} · completa {completezza(x)}%</p>)}
            <Button size="sm" variant="ghost" className="text-amber-200 px-0" onClick={() => void handleSave(true)}>È un'altra ditta: salva comunque</Button>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Annulla</Button>
          <Button onClick={() => void handleSave()} disabled={saving || hasErrors}>{saving ? "Salvataggio..." : hasErrors ? "Correggi i campi in rosso" : "Salva e compila"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
