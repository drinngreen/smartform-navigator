import { describe, expect, it } from "vitest";
import {
  buildDraftFieldValues,
  type FIRAlternativeDraftData,
  type TemplateField,
} from "../../components/fir/FIRAlternativeForm";
import { fontSizeMmPerCasella } from "../../lib/firOfficialPrint";
import { useFIRStore } from "../../stores/firStore";
import { useMNFIRStore } from "../../stores/mnFirStore";

const campo = (id: string, name: string, type: string): TemplateField =>
  ({ id, name, type, page: 1, x: 10, y: 10, width: 35, height: 1.5 }) as TemplateField;

const CAMPI = [
  campo("luogo", "luogo di produzione se diverso produttore", "short_text"),
  campo("data", "data inizio trasporto", "date"),
  campo("ora", "ora inizio trasporto", "time"),
];

// Formulario BPJMG 000618 CK del 29/12/2026: cantiere e ora erano salvati ma non stampati.
const bozza = (form_data: Record<string, unknown>, data_partenza: string | null = "2026-12-29"): FIRAlternativeDraftData =>
  ({ status: "bozza", data_partenza, form_data }) as FIRAlternativeDraftData;

describe("stampa: cantiere e ora di inizio trasporto", () => {
  it("stampa il cantiere compilato nei suoi campi al punto 1", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({
      produttore_luogo_produzione: null,
      cantiere_indirizzo: "VIA SAN GIUSTO  5/A", cantiere_cap: "10036", cantiere_comune: "Settimo Torinese", cantiere_provincia: "to",
    }));
    expect(v.luogo).toBe("VIA SAN GIUSTO  5/A - 10036 Settimo Torinese (TO)");
  });

  it("il testo libero del luogo di produzione ha la precedenza", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({ produttore_luogo_produzione: "Cantiere Alfa", cantiere_indirizzo: "VIA X 1" }));
    expect(v.luogo).toBe("Cantiere Alfa");
  });

  it("stampa l'ora scritta nel formulario, non la mezzanotte della data", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({ data_inizio_trasporto: "2026-12-29", ora_inizio_trasporto: "16:23" }));
    expect(v.ora).toBe("16:23");
    expect(v.data).toBe("2026-12-29");
  });

  it("stessa ora anche con la data riletta dal database a mezzanotte UTC", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({ data_inizio_trasporto: "2026-12-29", ora_inizio_trasporto: "16:23" }, "2026-12-29T00:00:00+00:00"));
    expect(v.ora).toBe("16:23");
  });

  it("senza ora indicata la casella resta vuota, mai 01:00", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({ data_inizio_trasporto: "2026-12-29", ora_inizio_trasporto: null }));
    expect(v.ora).toBeUndefined();
  });

  it("le bozze vecchie con data e ora insieme continuano a stampare l'ora", () => {
    const v = buildDraftFieldValues(CAMPI, bozza({}, "2026-12-29T09:40"));
    expect(v.ora).toBe("09:40");
    expect(v.data).toBe("2026-12-29");
  });

  it("riduce il carattere solo per i testi che non entrano nella casella", () => {
    expect(fontSizeMmPerCasella("PIAZZA PIO XI 1", 30)).toBe(3.2);
    const lungo = fontSizeMmPerCasella("VIA SAN GIUSTO 5/A - 10036 Settimo Torinese (TO)", 30);
    expect(lungo).toBeLessThan(3.2);
    expect(lungo * 0.6 * 48).toBeLessThanOrEqual(58.8 + 0.5);
    expect(fontSizeMmPerCasella("x".repeat(400), 30)).toBe(1.8);
  });

  it("riaprendo la bozza restano il giorno, l'ora e il cantiere scritti (entrambe le app)", () => {
    const riga = {
      numero_fir: "BPJMG 000618 CK", status: "bozza", data_partenza: "2026-12-29T00:00:00+00:00",
      form_data: { data_inizio_trasporto: "2026-12-29", ora_inizio_trasporto: "16:23", cantiere_indirizzo: "VIA SAN GIUSTO 5/A", cantiere_comune: "Settimo Torinese" },
    } as any;
    for (const store of [useFIRStore, useMNFIRStore]) {
      store.getState().loadFromDatabase(riga);
      const d = store.getState().data as any;
      expect(d.oraDataInizioTrasporto).toBe("2026-12-29");
      expect(d.oraInizioTrasporto).toBe("16:23");
      expect(d.cantiereIndirizzo).toBe("VIA SAN GIUSTO 5/A");
    }
  });
});
