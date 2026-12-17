import { describe, expect, it } from "vitest";
import { righeLocaliMancanti, type FormularioSalvato } from "@/lib/firDaFirmareLocali";
import { normalizzaNumeroFir } from "@/lib/firProduttoreGiacenza";

const riga = (numero: string, rentri: string | null): FormularioSalvato => ({
  id: numero,
  numero_fir: numero,
  status: "bozza",
  tenant_id: "77ec9a3d-602e-438f-97bf-1c69abd8f691",
  updated_at: "2026-12-17T11:16:43Z",
  rentri_fir_id: rentri,
});

describe("FIR da firmare: formulari inviati al RENTRI non restituiti dalla lettura", () => {
  it("FRVKM 001673 CF, inviato al RENTRI, compare anche se il RENTRI non lo restituisce", () => {
    const out = righeLocaliMancanti([riga("FRVKM 001673 CF", "FRVKM 001673 CF")], new Set());
    expect(out.map((f) => f.numero_fir)).toEqual(["FRVKM 001673 CF"]);
  });

  it("una bozza mai inviata al RENTRI non compare", () => {
    expect(righeLocaliMancanti([riga("FRVKM 001672 NZ", null)], new Set())).toEqual([]);
  });

  it("un formulario già letto dal RENTRI non viene duplicato", () => {
    const letti = new Set([normalizzaNumeroFir("FRVKM 001673 CF")]);
    expect(righeLocaliMancanti([riga("FRVKM001673CF", "FRVKM 001673 CF")], letti)).toEqual([]);
  });
});
