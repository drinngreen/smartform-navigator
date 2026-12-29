/**
 * Stampa del MODULO UFFICIALE del formulario (3 pagine ministeriali) con i dati
 * compilati fino a quel momento, valida sia per il modulo alternativo sia per il
 * modulo standard (MNFIRFormComplete).
 *
 * Le decorazioni obbligatorie (numero FIR in alto e in basso a destra, dicitura di
 * vidimazione virtuale con data/ora di produzione e QR Code RENTRI 28x28 mm) sono
 * prodotte da `firPrintDecorations`.
 */
import { supabase } from "@/lib/supabaseClient";
import pag1 from "@/assets/formulario_pag_1.png";
import pag2 from "@/assets/formulario_pag_2.png";
import pag3 from "@/assets/formulario_pag_3.png";
import {
  buildDraftFieldValues,
  isNumeroFirFieldName,
  type TemplateField,
  type FIRAlternativeDraftData,
} from "@/components/fir/FIRAlternativeForm";
import {
  buildPageDecorationsHtml,
  resolveFirQrDataUrl,
  type PrintCliente,
} from "@/lib/firPrintDecorations";
import { officialPrintFieldGeometry, formatPrintValue } from "@/lib/firPrintLayout";
import { apriFinestraStampa, type FinestraStampa } from "@/lib/finestraStampa";

const PAGE_IMAGES = [pag1, pag2, pag3];

export async function loadOfficialTemplateFields(): Promise<TemplateField[]> {
  const { data } = await supabase
    .from("fir_form_templates")
    .select("fields")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return ((data?.fields as unknown as TemplateField[]) || []).filter(Boolean);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Carattere della casella: 3,2 mm, ridotto solo quanto serve perché un testo lungo
 * (cantiere completo, tipo di autorizzazione) non venga tagliato; mai sotto 1,8 mm.
 * Courier: ogni carattere è largo 0,6 volte il corpo; foglio stampabile prudente 200 mm.
 */
export function fontSizeMmPerCasella(testo: string, larghezzaPercento: number): number {
  const larghezzaMm = (larghezzaPercento / 100) * 200 - 1.2;
  const caratteri = Math.max(1, testo.length);
  const cheEntra = larghezzaMm / (caratteri * 0.6);
  return Math.round(Math.max(1.8, Math.min(3.2, cheEntra)) * 100) / 100;
}

function buildPagesHtml(
  fields: TemplateField[],
  values: Record<string, string | boolean>,
  numeroFir: string,
  decorationsFor: (page: number) => string,
): string {
  return [1, 2, 3]
    .map((pageNum) => {
      const inner = fields
        .filter((f) => f.page === pageNum)
        .map((field) => {
          if (isNumeroFirFieldName(field.name)) return ""; // stampato dalle decorazioni
          const raw = values[field.id];
          const val = typeof raw === "boolean" ? (raw ? "X" : "") : formatPrintValue(String(raw ?? ""), field.type).replace(/\s+/g, " ").trim();
          if (!val) return "";
          const geometry = officialPrintFieldGeometry(field);
          return `<span style="position:absolute;left:${geometry.x}%;top:${geometry.y}%;width:${geometry.width}%;height:${geometry.height}%;display:flex;align-items:center;font-family:'Courier New',monospace;font-size:${fontSizeMmPerCasella(val, geometry.width)}mm;font-weight:700;line-height:1;color:#12275c;overflow:hidden;white-space:nowrap;padding:0 0.6mm;box-sizing:border-box;">${escapeHtml(val)}</span>`;
        })
        .join("");
      return `<div style="position:relative;page-break-after:always;"><img src="${PAGE_IMAGES[pageNum - 1]}" style="width:100%;height:auto;display:block;" />${inner}${decorationsFor(pageNum)}</div>`;
    })
    .join("");
}


export interface OfficialPrintOptions {
  /** Dati del formulario (stessa forma del record `fir_forms`). */
  draft: FIRAlternativeDraftData;
  numeroFir?: string | null;
  cliente?: PrintCliente | null;
  /** Se true stampa il modulo vuoto (solo decorazioni + numero FIR). */
  blank?: boolean;
  /** QR ufficiale già recuperato dal RENTRI, per evitare una seconda lettura. */
  qrDataUrl?: string | null;
  /** Solo cartacei: consente la stampa anche se RENTRI non restituisce il QR. */
  allowWithoutQr?: boolean;
  onMissingQr?: () => void;
  /**
   * Finestra già aperta dal chiamante al momento del clic. Serve quando prima della
   * stampa c'è un salvataggio o una lettura: aperta dopo, il browser la blocca.
   */
  finestra?: FinestraStampa;
}

/**
 * Apre la finestra di stampa con il modulo ufficiale compilato e avvia la stampa
 * quando le pagine del modulo sono caricate. Se il browser blocca i popup stampa
 * dalla pagina corrente. In caso di errore la finestra viene chiusa.
 */
export async function printOfficialFir(options: OfficialPrintOptions): Promise<boolean> {
  // Prima di ogni attesa: così il browser collega la finestra al clic.
  const finestra = options.finestra ?? apriFinestraStampa();
  try {
    await componiEStampa(options, finestra);
    return true;
  } catch (errore) {
    finestra.chiudi();
    throw errore;
  }
}

async function componiEStampa(options: OfficialPrintOptions, finestra: FinestraStampa): Promise<void> {
  const { draft, blank } = options;
  const numeroFir = String(options.numeroFir || draft.numero_fir || "").trim();

  const fields = await loadOfficialTemplateFields();
  if (fields.length === 0) {
    throw new Error("Configurazione del modulo ufficiale non disponibile: PDF compilato non generato");
  }
  const values = blank ? {} : buildDraftFieldValues(fields, draft);
  const qrDataUrl = options.qrDataUrl || (numeroFir
    ? await resolveFirQrDataUrl(numeroFir, options.cliente)
    : null);
  if (numeroFir && !qrDataUrl && !options.allowWithoutQr) {
    throw new Error("QR ufficiale RENTRI non disponibile: stampa bloccata per evitare un formulario incompleto");
  }
  if (numeroFir && !qrDataUrl) options.onMissingQr?.();

  const producedAt = new Date();
  const decorationsFor = (page: number) =>
    buildPageDecorationsHtml({
      numeroFir,
      cliente: options.cliente,
      qrDataUrl,
      producedAt,
      page,
      omitVidimazione: Boolean(options.allowWithoutQr && !qrDataUrl),
    });

  const pagesHtml = buildPagesHtml(fields, values as Record<string, string | boolean>, numeroFir, decorationsFor);
  await finestra.stampa(pagesHtml, `FIR ${numeroFir}`);
}
