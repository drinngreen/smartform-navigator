import { describe, expect, it } from "vitest";
import { mnInitialFIRData } from "@/stores/mnFirStore";
import { initialFIRData } from "@/stores/firStore";
import { FIR_PUNTO_6_PRESET } from "@/lib/firPunto6Preset";
import { statoFisicoDbValue } from "@/data/statiFisici";
import {
  buildDraftFieldValues,
  buildPunto6PresetValues,
  type FIRAlternativeDraftData,
  type TemplateField,
} from "@/components/fir/FIRAlternativeForm";

const fields: TemplateField[] = [
  { id: "stato", name: "stato_fisico", type: "short_text", page: 1, x: 0, y: 0, width: 20, height: 2 },
  { id: "aspetto", name: "alla_rinfusa", type: "checkbox", page: 1, x: 20, y: 0, width: 5, height: 2 },
];

const draft = (overrides: Partial<FIRAlternativeDraftData>): FIRAlternativeDraftData => ({
  id: "fir-1",
  status: "bozza",
  ...overrides,
});

describe("preset punto 6 dei formulari", () => {
  it("imposta Solido e Alla rinfusa nei nuovi moduli principali", () => {
    for (const data of [mnInitialFIRData, initialFIRData]) {
      expect(data.statoFisico).toBe(FIR_PUNTO_6_PRESET.statoFisico);
      expect(statoFisicoDbValue(data.statoFisico)).toBe("solido");
      expect(data.aspettoEsteriore).toBe("rinfusa");
    }
  });

  it("imposta gli stessi valori nel modulo alternativo", () => {
    expect(buildPunto6PresetValues(fields)).toEqual({ stato: "2", aspetto: true });
  });

  it("completa una nuova bozza vuota senza cambiare le scelte già salvate", () => {
    expect(buildDraftFieldValues(fields, draft({ stato_fisico: null, form_data: {} }))).toEqual({ stato: "2", aspetto: true });
    expect(buildDraftFieldValues(fields, draft({
      stato_fisico: "liquido",
      form_data: { aspetto_rinfusa: false, aspetto_colli: true },
    }))).toEqual({ stato: "4", aspetto: false });
  });

  it("non aggiunge valori a un formulario storico che non li conteneva", () => {
    expect(buildDraftFieldValues(fields, draft({ status: "completato", stato_fisico: null, form_data: {} }))).toEqual({});
  });
});
