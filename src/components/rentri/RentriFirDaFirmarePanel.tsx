import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, RefreshCw, PenLine, Search, PackageMinus } from "lucide-react";
import {
  dettaglioFormularioRentri,
  accettaFirInArrivoDestinatario,
  rentriConfigKey,
  RENTRI_CF_SOGGETTO,
  RENTRI_UNITA_LOCALI,
  type RentriCliente,
} from "@/lib/rentriVpsApi";
import { supabase } from "@/lib/supabaseClient";
import {
  dataFir,
  normalizzaCf,
  normalizzaNumeroFir,
  oggiIso,
  registraScaricoProduttore,
  ruoliFir,
  scaricoProduttoreAmmesso,
  ALIAS_MULTY,
  ALIAS_NIYOL,
  MULTY_CF,
} from "@/lib/firProduttoreGiacenza";
import { applicaChiusuraDestinatario } from "@/lib/chiusuraDestinatarioGiacenza";
import { leggiTutteLePagineFormulari } from "@/lib/rentriFirIntermediario";
import { righeLocaliMancanti, type FormularioSalvato } from "@/lib/firDaFirmareLocali";

const NIYOL_TENANT_ID = "819c783e-78dd-4080-8265-802e75b0d813";
const TENANT_SOCIETA: Record<string, "multy" | "niyol"> = {
  "77ec9a3d-602e-438f-97bf-1c69abd8f691": "multy",
  [NIYOL_TENANT_ID]: "niyol",
};


/** Impianti di destino per cliente: solo dove esiste un impianto autorizzato a ricevere. */
const IMPIANTO_DESTINO: Record<string, { impianto_id: string; tenant_id: string }> = {
  multy: {
    impianto_id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    tenant_id: "77ec9a3d-602e-438f-97bf-1c69abd8f691",
  },
};

const SOCIETA: { key: "multy" | "niyol"; label: string }[] = [
  { key: "multy", label: "Multyproget" },
  { key: "niyol", label: "Niyol" },
];

const ALIAS: Record<"multy" | "niyol", string[]> = { multy: ALIAS_MULTY, niyol: ALIAS_NIYOL };

const SOGGETTI = SOCIETA.map((s) => ({
  cf: RENTRI_CF_SOGGETTO[s.key] ?? "",
  label: s.label,
  alias: ALIAS[s.key],
}));

const chiaveDaLabel = (label: string): "multy" | "niyol" | null =>
  SOCIETA.find((s) => s.label === label)?.key ?? null;

interface FirRow {
  societa: "multy" | "niyol";
  societaLabel: string;
  numero_fir: string;
  codice_eer: string;
  quantita: number;
  unita_misura: string;
  stato: string;
  data_creazione: string;
  data_emissione?: string;
  produttore_nome: string;
  produttore_cf: string;
  produttore_indirizzo: string;
  num_iscr_sito: string;
  destinatario_nome: string;
  destinatario_cf: string;
  trasportatore_nome: string;
  trasportatore_cf: string;
  ruoli: string[];
  ruolo: string;
  societaFirma: "multy" | "niyol" | null;
  accettato: boolean;
  /** Riga presa dal programma (registrata sul RENTRI) ma non riletta ora dal RENTRI. */
  locale?: boolean;
  raw: Record<string, unknown>;
}

function mapRow(d: any, societa: "multy" | "niyol", societaLabel: string): FirRow {
  const destinatari: any[] = Array.isArray(d.destinatari)
    ? d.destinatari
    : [d.destinatario ?? { codice_fiscale: d.destinatario_codice_fiscale }].filter(Boolean);
  const trasportatori: any[] = Array.isArray(d.trasportatori)
    ? d.trasportatori
    : [d.trasportatore].filter(Boolean);
  const prod = d.produttore ?? {};
  const prodCf = String(prod.codice_fiscale ?? "");

  // Ruoli: unione su tutti i destinatari/trasportatori indicati sul formulario.
  const ruoliSet = new Set<string>();
  const combinazioni = Math.max(destinatari.length, trasportatori.length, 1);
  for (let i = 0; i < combinazioni; i++) {
    const dst = destinatari[i] ?? destinatari[0] ?? {};
    const trs = trasportatori[i] ?? trasportatori[0] ?? {};
    for (const r of ruoliFir(
      {
        produttore_cf: prodCf,
        produttore_nome: prod.denominazione,
        trasportatore_cf: String(trs.codice_fiscale ?? ""),
        trasportatore_nome: trs.denominazione,
        destinatario_cf: String(dst.codice_fiscale ?? ""),
        destinatario_nome: dst.denominazione,
      },
      SOGGETTI,
    ))
      ruoliSet.add(r);
  }
  const ruoli = [...ruoliSet];

  // Destinatario da mostrare: se uno dei nostri è destinatario, si mostra quello.
  const nostroDest =
    destinatari.find((x) =>
      SOGGETTI.some(
        (s) =>
          normalizzaCf(x?.codice_fiscale) === normalizzaCf(s.cf) ||
          ruoli.includes(`${s.label} destinatario`),
      ),
    ) ?? destinatari[0] ?? {};
  const dest = nostroDest;
  const tras = trasportatori[0] ?? {};
  const destCf = String(dest.codice_fiscale ?? d.destinatario_codice_fiscale ?? "");
  const trasCf = String(tras.codice_fiscale ?? "");

  const labelDest = SOGGETTI.find((s) => ruoli.includes(`${s.label} destinatario`))?.label ?? null;

  return {
    societa,
    societaLabel,
    societaFirma: labelDest ? chiaveDaLabel(labelDest) : null,
    numero_fir: normalizzaNumeroFir(d.numero_fir),
    codice_eer: String(d.codice_eer ?? ""),
    quantita: Number(d.quantita ?? 0),
    unita_misura: String(d.unita_misura ?? "kg"),
    stato: String(d.stato ?? ""),
    data_creazione: String(d.data_creazione ?? ""),
    data_emissione: d.data_emissione ? String(d.data_emissione) : undefined,
    produttore_nome: String(prod.denominazione ?? ""),
    produttore_cf: prodCf,
    produttore_indirizzo: [prod.indirizzo, prod.civico, prod.comune].filter(Boolean).join(" "),
    num_iscr_sito: String(d.num_iscr_sito ?? ""),
    destinatario_nome: String(dest.denominazione ?? ""),
    destinatario_cf: destCf,
    trasportatore_nome: String(tras.denominazione ?? ""),
    trasportatore_cf: trasCf,
    ruoli,
    ruolo: ruoli.join(" + ") || "—",
    accettato: Boolean(d.accettazione) || String(d.stato ?? "").toLowerCase().startsWith("accett"),
    raw: d,
  };
}

function fmtDate(v?: string) {
  if (!v) return "—";
  const dt = new Date(v);
  return Number.isNaN(dt.getTime()) ? v : dt.toLocaleString("it-IT");
}

export function RentriFirDaFirmarePanel({ cliente }: { cliente: RentriCliente }) {
  const [societaSel, setSocietaSel] = useState<"tutte" | "multy" | "niyol">("tutte");
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<FirRow[]>([]);
  const [filtro, setFiltro] = useState<"da_firmare" | "tutti">("tutti");
  const [ruoloSel, setRuoloSel] = useState<"tutti" | "produttore" | "trasportatore" | "destinatario">("tutti");
  const [q, setQ] = useState("");
  // Periodo letto dal RENTRI: breve all'apertura (poche chiamate), 30 giorni solo su scelta.
  const [giorni, setGiorni] = useState<7 | 30>(7);
  const [avvisoRentri, setAvvisoRentri] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ numero: string; data: unknown } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [scaricando, setScaricando] = useState<string | null>(null);

  // firma
  const [firmaFir, setFirmaFir] = useState<FirRow | null>(null);
  const [kg, setKg] = useState("");
  const [dataArrivo, setDataArrivo] = useState(() => new Date().toISOString().slice(0, 10));
  const [oraArrivo, setOraArrivo] = useState(() => new Date().toTimeString().slice(0, 5));
  const [esito, setEsito] = useState<"accettato" | "parziale" | "respinto">("accettato");
  const [motivazione, setMotivazione] = useState("");
  const [firmando, setFirmando] = useState(false);

  const carica = useCallback(async () => {
    setLoading(true);
    // Si leggono SEMPRE entrambe le società: un formulario trasportato da Niyol può
    // avere Multyproget come produttore e deve comunque risultare visibile.
    const perNumero = new Map<string, FirRow>();
    const errori: string[] = [];
    const al = oggiIso();
    const dal = new Date(Date.now() - (giorni - 1) * 86400000).toISOString().slice(0, 10);
    for (const s of SOCIETA) {
      const cf = RENTRI_CF_SOGGETTO[s.key] ?? "";
      const ul = RENTRI_UNITA_LOCALI[s.key] ?? "";
      try {
        // Lettura a finestre di date: una sola chiamata restituisce al massimo una pagina
        // e i formulari più recenti restavano fuori dall'elenco.
        const { response: res, items } = await leggiTutteLePagineFormulari(
          s.key as RentriCliente,
          `/formulari/v1.0?identificativo_soggetto=${cf}&num_iscr_sito=${ul}`,
          dal,
          al,
        );
        if (!res?.success) throw new Error(res?.userMessage || res?.error || "Errore RENTRI");
        for (const d of items) {
          const row = mapRow(d, s.key, s.label);
          if (!row.numero_fir) continue;
          const esistente = perNumero.get(row.numero_fir);
          // un solo record per numero: si tiene quello con più informazioni
          if (!esistente || (!esistente.codice_eer && row.codice_eer) || (!esistente.stato && row.stato)) {
            perNumero.set(row.numero_fir, row);
          }
        }
      } catch (e: any) {
        errori.push(`${s.label}: ${e.message}`);
      }
    }

    // Formulari che il programma ha registrato sul RENTRI e che la lettura qui sopra non ha
    // restituito (RENTRI bloccato o lento): si mostrano comunque, dichiarando che lo stato
    // non è stato riletto. Sola lettura, nessuna modifica.
    let aggiunti = 0;
    try {
      const { data, error } = await (supabase as any)
        .from("fir_forms")
        .select(
          "id,numero_fir,status,tenant_id,codice_eer,quantita,unita_misura,data_partenza,updated_at,produttore_denominazione,produttore_codice_fiscale,produttore_indirizzo,trasportatore_denominazione,trasportatore_codice_fiscale,destinatario_denominazione,destinatario_codice_fiscale,form_data->>rentri_fir_id",
        )
        .in("tenant_id", Object.keys(TENANT_SOCIETA))
        .eq("status", "bozza")
        .eq("deleted_by_user", false)
        .not("form_data->>rentri_fir_id", "is", null)
        .gte("updated_at", `${dal}T00:00:00Z`)
        .order("updated_at", { ascending: false })
        .order("id")
        .limit(500);
      if (error) throw error;
      const mancanti = righeLocaliMancanti((data ?? []) as FormularioSalvato[], new Set(perNumero.keys()));
      for (const f of mancanti) {
        const societa = TENANT_SOCIETA[f.tenant_id] ?? "multy";
        const label = SOCIETA.find((x) => x.key === societa)!.label;
        const row = mapRow(
          {
            numero_fir: f.numero_fir,
            codice_eer: f.codice_eer,
            quantita: f.quantita,
            unita_misura: f.unita_misura,
            data_creazione: f.updated_at,
            data_emissione: f.data_partenza ?? f.updated_at,
            produttore: {
              codice_fiscale: f.produttore_codice_fiscale,
              denominazione: f.produttore_denominazione,
              indirizzo: f.produttore_indirizzo,
            },
            trasportatori: [{ codice_fiscale: f.trasportatore_codice_fiscale, denominazione: f.trasportatore_denominazione }],
            destinatari: [{ codice_fiscale: f.destinatario_codice_fiscale, denominazione: f.destinatario_denominazione }],
          },
          societa,
          label,
        );
        if (!row.numero_fir) continue;
        if (!row.ruoli.length) {
          row.ruoli = [`${label} (formulario del programma)`];
          row.ruolo = row.ruoli[0];
        }
        row.locale = true;
        row.accettato = false;
        row.stato = "Inviato al RENTRI · stato non riletto";
        perNumero.set(row.numero_fir, row);
        aggiunti++;
      }
    } catch (e: any) {
      errori.push(`Formulari del programma: ${e.message}`);
    }

    const acc = [...perNumero.values()];
    acc.sort((a, b) => (b.data_emissione ?? b.data_creazione).localeCompare(a.data_emissione ?? a.data_creazione));
    setRows(acc);
    setLoading(false);
    setAvvisoRentri(
      errori.length
        ? `Il RENTRI non ha risposto (${errori.join(" · ")}). ${aggiunti} formulari qui sotto arrivano dal programma: risultano inviati al RENTRI, ma lo stato non è stato riletto ora.`
        : aggiunti
          ? `${aggiunti} formulari risultano inviati al RENTRI dal programma ma il RENTRI non li ha restituiti in elenco: stato non riletto.`
          : null,
    );
    if (errori.length) toast.error(`RENTRI — ${errori.join(" · ")}`);
    else toast.success(`${acc.length} formulari letti dal RENTRI`);
  }, [giorni]);

  useEffect(() => {
    carica();
  }, [carica]);

  const visibili = useMemo(() => {
    const term = q.trim().toLowerCase();
    const labelSel = societaSel === "tutte" ? null : SOCIETA.find((s) => s.key === societaSel)?.label ?? null;
    return rows
      .filter((r) => (labelSel ? r.ruoli.some((x) => x.startsWith(labelSel)) : true))
      .filter((r) => (filtro === "tutti" ? true : !r.accettato))
      .filter((r) => {
        if (ruoloSel === "tutti") return true;
        const cerca = (suffisso: string) =>
          r.ruoli.some((x) => (labelSel ? x === `${labelSel} ${suffisso}` : x.endsWith(suffisso)));
        return cerca(ruoloSel);
      })
      .filter((r) =>
        !term
          ? true
          : [r.numero_fir, r.codice_eer, r.produttore_nome, r.destinatario_nome, r.trasportatore_nome, r.ruolo]
              .join(" ")
              .toLowerCase()
              .includes(term),
      );
  }, [rows, societaSel, filtro, ruoloSel, q]);

  const conteggi = useMemo(() => {
    const out: Record<string, { tutti: number; daFirmare: number; produttore: number; trasportatore: number; destinatario: number }> = {};
    for (const s of SOCIETA) {
      const r = rows.filter((x) => x.ruoli.some((v) => v.startsWith(s.label)));
      out[s.key] = {
        tutti: r.length,
        daFirmare: r.filter((x) => !x.accettato).length,
        produttore: r.filter((x) => x.ruoli.includes(`${s.label} produttore`)).length,
        trasportatore: r.filter((x) => x.ruoli.includes(`${s.label} trasportatore`)).length,
        destinatario: r.filter((x) => x.ruoli.includes(`${s.label} destinatario`)).length,
      };
    }
    return out;
  }, [rows]);

  const apriDettaglio = async (r: FirRow) => {
    setDetailLoading(true);
    setDetail({ numero: r.numero_fir, data: null });
    try {
      const res = await dettaglioFormularioRentri(
        r.societa as RentriCliente,
        r.numero_fir,
        RENTRI_CF_SOGGETTO[r.societa] ?? "",
        RENTRI_UNITA_LOCALI[r.societa] ?? "",
      );
      if (!res.success) throw new Error(res.error || "Errore RENTRI");
      setDetail({ numero: r.numero_fir, data: res.data });
    } catch (e: any) {
      toast.error(`Dettaglio: ${e.message}`);
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  /** Scarico dal magazzino Multyproget: solo conferma umana, riga per riga. */
  const scaricaMagazzino = async (r: FirRow) => {
    const conferma = window.confirm(
      `Registrare lo SCARICO dal magazzino Multyproget?\n\nFormulario ${r.numero_fir}\nCER ${r.codice_eer}\nQuantità ${r.quantita.toLocaleString("it-IT")} ${r.unita_misura}`,
    );
    if (!conferma) return;
    setScaricando(r.numero_fir);
    try {
      await registraScaricoProduttore({
        numero_fir: r.numero_fir,
        codice_eer: r.codice_eer,
        quantita: r.quantita,
        produttore_cf: r.produttore_cf,
        produttore_nome: r.produttore_nome,
        produttore_indirizzo: r.produttore_indirizzo,
        num_iscr_sito: r.num_iscr_sito,
        data_emissione: r.data_emissione,
        data_creazione: r.data_creazione,
        descrizione: `Uscita da magazzino Multyproget — FIR ${r.numero_fir} (${r.trasportatore_nome || "trasportatore"})`,
      });
      toast.success(`Scarico registrato per il formulario ${r.numero_fir}`);
    } catch (e: any) {
      toast.error(`Scarico non registrato: ${e.message}`);
    } finally {
      setScaricando(null);
    }
  };

  const apriFirma = (r: FirRow) => {
    setFirmaFir(r);
    setKg(String(r.quantita || ""));
    setEsito("accettato");
    setMotivazione("");
  };

  const confermaFirma = async () => {
    if (!firmaFir) return;
    if (!kg || Number(kg) <= 0) return toast.error("Inserisci i kg pesati a destino");
    if (!window.confirm(`Firmare l'accettazione del FIR ${firmaFir.numero_fir} su RENTRI?`)) return;
    setFirmando(true);
    try {
      const chiaveFirma = firmaFir.societaFirma ?? firmaFir.societa;
      const cfSoggetto = RENTRI_CF_SOGGETTO[chiaveFirma] ?? "";
      const unitaLocale = RENTRI_UNITA_LOCALI[chiaveFirma] ?? "";
      const res = await accettaFirInArrivoDestinatario(
        chiaveFirma as RentriCliente,
        firmaFir.numero_fir,
        {
          data_ora_ricezione: new Date(`${dataArrivo}T${oraArrivo}:00`).toISOString(),
          quantita_ricevuta: { valore: Number(kg), unita_misura: "kg" },
          esito_conferimento:
            esito === "parziale"
              ? "ACCETTATO_PARZIALMENTE"
              : esito === "respinto"
                ? "RESPINTO"
                : "ACCETTATO_TOTALMENTE",
          num_iscr_sito: unitaLocale,
          motivazione: motivazione || undefined,
        },
        cfSoggetto,
      );
      if (!res.success) throw new Error(res.error || "Errore firma");
      toast.success(`FIR ${firmaFir.numero_fir} accettato su RENTRI`);

      // Solo con esito confermato (totale o parziale) il rifiuto entra davvero in impianto.
      // La pesata certificata passa obbligatoriamente dal punto unico idempotente.
      const destino = IMPIANTO_DESTINO[firmaFir.societaFirma ?? firmaFir.societa];
      if (esito !== "respinto" && destino) {
        try {
          const applicazione = await applicaChiusuraDestinatario({
            tenantId: destino.tenant_id,
            impiantoId: destino.impianto_id,
            numeroFir: firmaFir.numero_fir,
            cer: firmaFir.codice_eer,
            quantitaKg: Number(kg),
            esito,
            descrizione: `FIR ${firmaFir.numero_fir} — ${firmaFir.produttore_nome || "produttore"}`,
            causale: "FIR_DIGITALE_CHIUSO_RENTRI",
          });
          if (applicazione.applicato === true) toast.success("Carico registrato in impianto e giacenze aggiornate");
          else toast.info(applicazione.motivo);
        } catch (movErr: any) {
          toast.error(
            `Firma inviata, ma il carico in impianto non è stato registrato: ${movErr?.message || String(movErr)}`,
          );
        }
      } else if (esito !== "respinto" && !destino) {
        toast.info("Firma inviata. Per questa società non è configurato un impianto di destino.");
      }


      setFirmaFir(null);
      carica();
    } catch (e: any) {
      toast.error(`Firma non riuscita: ${e.message}`);
    } finally {
      setFirmando(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={carica}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60"
        >
          {loading ? <Loader2 className="animate-spin" size={14} /> : <RefreshCw size={14} />}
          Cerca su RENTRI
        </button>

        <div className="flex overflow-hidden rounded-md border border-border">
          {(["tutte", "multy", "niyol"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setSocietaSel(s)}
              className={`px-3 py-2 text-xs font-semibold ${
                societaSel === s ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"
              }`}
            >
              {s === "tutte" ? "Multy + Niyol" : s === "multy" ? "Multyproget" : "Niyol"}
            </button>
          ))}
        </div>

        <div className="flex overflow-hidden rounded-md border border-border">
          {(["da_firmare", "tutti"] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFiltro(f)}
              className={`px-3 py-2 text-xs font-semibold ${
                filtro === f ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"
              }`}
            >
              {f === "da_firmare" ? "Da firmare" : "Tutti"}
            </button>
          ))}
        </div>

        <div className="flex overflow-hidden rounded-md border border-border">
          {(["tutti", "produttore", "trasportatore", "destinatario"] as const).map((rl) => (
            <button
              key={rl}
              onClick={() => setRuoloSel(rl)}
              className={`px-3 py-2 text-xs font-semibold ${
                ruoloSel === rl ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"
              }`}
            >
              {rl === "tutti" ? "Tutti i ruoli" : rl === "produttore" ? "Produttore" : rl === "trasportatore" ? "Trasportatore" : "Destinatario"}
            </button>
          ))}
        </div>

        <div className="flex overflow-hidden rounded-md border border-border">
          {([7, 30] as const).map((g) => (
            <button
              key={g}
              onClick={() => setGiorni(g)}
              disabled={loading}
              className={`px-3 py-2 text-xs font-semibold ${
                giorni === g ? "bg-primary text-primary-foreground" : "bg-card text-muted-foreground"
              }`}
            >
              Ultimi {g} giorni
            </button>
          ))}
        </div>

        <div className="relative">
          <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cerca numero, CER, ditta…"
            className="rounded-md border border-border bg-background py-2 pl-7 pr-3 text-sm"
          />
        </div>
      </div>

      {avvisoRentri && (
        <div role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
          {avvisoRentri}
        </div>
      )}

      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        {SOCIETA.map((s) => (
          <span key={s.key} className="rounded-md border border-border/50 px-2 py-1">
            <strong className="text-foreground">{s.label}</strong> · {conteggi[s.key]?.tutti ?? 0} sul RENTRI ·{" "}
            <span className="text-amber-500">{conteggi[s.key]?.daFirmare ?? 0} non chiusi</span> · produttore{" "}
            {conteggi[s.key]?.produttore ?? 0} · trasportatore {conteggi[s.key]?.trasportatore ?? 0} · destinatario{" "}
            {conteggi[s.key]?.destinatario ?? 0} · CF {RENTRI_CF_SOGGETTO[s.key]}
          </span>
        ))}
        <span>{visibili.length} righe mostrate</span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left">Società</th>
              <th className="px-3 py-2 text-left">Numero FIR</th>
              <th className="px-3 py-2 text-left">Ruolo</th>
              <th className="px-3 py-2 text-left">CER</th>
              <th className="px-3 py-2 text-left">Produttore</th>
              <th className="px-3 py-2 text-left">Trasportatore</th>
              <th className="px-3 py-2 text-left">Destinatario</th>
              <th className="px-3 py-2 text-right">Q.tà</th>
              <th className="px-3 py-2 text-left">Stato</th>
              <th className="px-3 py-2 text-left">Emissione</th>
              <th className="px-3 py-2 text-right">Azioni</th>
            </tr>
          </thead>
          <tbody>
            {visibili.map((r) => (
              <tr key={`${r.societa}-${r.numero_fir}`} className="border-t border-border">
                <td className="px-3 py-2 text-xs font-semibold">
                  {[...new Set(r.ruoli.map((x) => x.split(" ")[0]))].join(" + ") || r.societaLabel}
                </td>
                <td className="px-3 py-2 font-mono text-xs font-bold">{r.numero_fir}</td>
                <td className="px-3 py-2 text-xs">{r.ruolo}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.codice_eer}</td>
                <td className="px-3 py-2 text-xs">{r.produttore_nome}</td>
                <td className="px-3 py-2 text-xs">{r.trasportatore_nome}</td>
                <td className="px-3 py-2 text-xs">{r.destinatario_nome}</td>
                <td className="px-3 py-2 text-right font-mono text-xs">
                  {r.quantita.toLocaleString("it-IT")} {r.unita_misura}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      r.accettato ? "bg-emerald-500/15 text-emerald-600" : "bg-amber-500/15 text-amber-600"
                    }`}
                    title={r.locale ? "Dato del programma: il RENTRI non è stato riletto per questo formulario" : undefined}
                  >
                    {r.stato || (r.accettato ? "Accettato" : "Da firmare")}
                  </span>
                </td>
                <td className="px-3 py-2 text-xs">{fmtDate(r.data_emissione ?? r.data_creazione)}</td>
                <td className="px-3 py-2 text-right">
                  <div className="flex justify-end gap-1">
                    <button
                      onClick={() => apriDettaglio(r)}
                      className="rounded border border-border px-2 py-1 text-[11px]"
                    >
                      Dettaglio
                    </button>
                    {!r.locale && !r.accettato && r.societaFirma && (
                      <button
                        onClick={() => apriFirma(r)}
                        className="inline-flex items-center gap-1 rounded bg-amber-500 px-2 py-1 text-[11px] font-semibold text-black"
                      >
                        <PenLine size={11} /> Firma destinatario
                      </button>
                    )}
                    {!r.accettato && !r.societaFirma && r.ruoli.some((x) => x.endsWith("produttore")) && (
                      <span className="rounded border border-amber-500/40 px-2 py-1 text-[11px] text-amber-600">
                        Come produttore · {r.stato || "in lavorazione"}
                      </span>
                    )}
                    {!r.locale && scaricoProduttoreAmmesso({
                      numero_fir: r.numero_fir,
                      codice_eer: r.codice_eer,
                      quantita: r.quantita,
                      produttore_cf: r.produttore_cf,
                      produttore_nome: r.produttore_nome,
                      produttore_indirizzo: r.produttore_indirizzo,
                      num_iscr_sito: r.num_iscr_sito,
                      data_emissione: r.data_emissione,
                      data_creazione: r.data_creazione,
                    }).ok && (
                      <button
                        onClick={() => scaricaMagazzino(r)}
                        disabled={scaricando === r.numero_fir}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-60"
                      >
                        {scaricando === r.numero_fir ? (
                          <Loader2 className="animate-spin" size={11} />
                        ) : (
                          <PackageMinus size={11} />
                        )}
                        Registra lo scarico dal magazzino
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {visibili.length === 0 && !loading && (
              <tr>
                <td colSpan={11} className="px-3 py-6 text-center text-sm text-muted-foreground">
                  Nessun formulario trovato su RENTRI con questo filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {detail && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 p-4"
          onClick={() => setDetail(null)}
          onKeyDown={(e) => e.key === "Escape" && setDetail(null)}
>
          <div
            className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-lg border border-border bg-card p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-bold">Dettaglio RENTRI · {detail.numero}</h3>
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="rounded border border-border bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground"
              >
                ✕ Chiudi
              </button>
            </div>

            {detailLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="animate-spin" size={14} /> Caricamento…
              </div>
            ) : (
              <pre className="whitespace-pre-wrap break-all rounded bg-muted/40 p-3 text-[11px]">
                {JSON.stringify(detail.data, null, 2)}
              </pre>
            )}
          </div>
        </div>
      )}

      {firmaFir && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md space-y-3 rounded-lg border border-border bg-card p-4">
            <h3 className="font-bold">
              Firma accettazione · {firmaFir.numero_fir} ({firmaFir.societaLabel})
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-xs">
                Data arrivo
                <input
                  type="date"
                  value={dataArrivo}
                  onChange={(e) => setDataArrivo(e.target.value)}
                  className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
                />
              </label>
              <label className="text-xs">
                Ora arrivo
                <input
                  type="time"
                  value={oraArrivo}
                  onChange={(e) => setOraArrivo(e.target.value)}
                  className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
                />
              </label>
            </div>
            <label className="block text-xs">
              Kg accettati a destino
              <input
                type="number"
                value={kg}
                onChange={(e) => setKg(e.target.value)}
                className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
              />
            </label>
            <label className="block text-xs">
              Esito
              <select
                value={esito}
                onChange={(e) => setEsito(e.target.value as typeof esito)}
                className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
              >
                <option value="accettato">Accettato totalmente</option>
                <option value="parziale">Accettato parzialmente</option>
                <option value="respinto">Respinto</option>
              </select>
            </label>
            {esito !== "accettato" && (
              <label className="block text-xs">
                Motivazione
                <input
                  value={motivazione}
                  onChange={(e) => setMotivazione(e.target.value)}
                  className="mt-1 w-full rounded border border-border bg-background px-2 py-1.5 text-sm"
                />
              </label>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setFirmaFir(null)} className="rounded border border-border px-3 py-1.5 text-sm">
                Annulla
              </button>
              <button
                onClick={confermaFirma}
                disabled={firmando}
                className="inline-flex items-center gap-2 rounded bg-amber-500 px-3 py-1.5 text-sm font-semibold text-black disabled:opacity-60"
              >
                {firmando ? <Loader2 className="animate-spin" size={14} /> : <PenLine size={14} />}
                Firma su RENTRI
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
