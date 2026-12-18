import { describe, it, expect } from "vitest";
import { bozzeMaiInviate, selezionaBozzeUsabili, type BozzaCandidata } from "@/lib/bozzeUsabiliCartaceo";

const b = (o: Partial<BozzaCandidata>): BozzaCandidata => ({ id: Math.random().toString(36), numero_fir: "FRVKM 001311 NC", created_at: "2026-09-17T10:00:00Z", status: "bozza", ...o });
const BLOCCHI = ["ZRZXR", "FRVKM"];
const pool = (...n: string[]) => new Map(n.map((x) => [x, "reserved"] as [string, string]));

describe("bozze usabili come formulario cartaceo", () => {
  it("scarta ciò che è arrivato al RENTRI, è già cartaceo, eliminato o di un altro blocco", () => {
    const r = bozzeMaiInviate([
      b({ numero_fir: "FRVKM 001311 NC" }),
      b({ numero_fir: "FRVKM 001673 CF", rentri_fir_id: "abc" }),
      b({ numero_fir: "FRVKM 001312 XF", formato: "cartaceo" }),
      b({ numero_fir: "FRVKM 001313 JP", deleted_by_user: true }),
      b({ numero_fir: "FRVKM 001316 MM", status: "inviato" }),
      b({ numero_fir: "BPJMG 000483 GY" }),
      b({ numero_fir: "TEST-1" }),
    ], BLOCCHI);
    expect(r.map((x) => x.numero)).toEqual(["FRVKM001311NC"]);
  });

  it("scarta i numeri che risultano già usati in registri, movimenti o letture RENTRI", () => {
    const c = bozzeMaiInviate([b({ numero_fir: "FRVKM 001311 NC" }), b({ numero_fir: "ZRZXR 000776 CV" })], BLOCCHI);
    const r = selezionaBozzeUsabili(c, new Set(["FRVKM001311NC"]), pool("FRVKM001311NC", "ZRZXR000776CV"));
    expect(r.map((x) => x.numero)).toEqual(["ZRZXR000776CV"]);
  });

  it("scarta i numeri non presenti nel serbatoio o già consumati", () => {
    const c = bozzeMaiInviate([b({ numero_fir: "FRVKM 001161 BP" }), b({ numero_fir: "FRVKM 001311 NC" }), b({ numero_fir: "FRVKM 001319 RL" })], BLOCCHI);
    const stati = new Map([["FRVKM001311NC", "consumed"], ["FRVKM001319RL", "reserved"]]);
    expect(selezionaBozzeUsabili(c, new Set(), stati).map((x) => x.numero)).toEqual(["FRVKM001319RL"]);
  });

  it("parte dalla bozza più vecchia e tiene una sola riga per numero", () => {
    const c = bozzeMaiInviate([
      b({ id: "nuova", numero_fir: "FRVKM 001504 FV", created_at: "2026-11-16T09:00:00Z" }),
      b({ id: "vecchia", numero_fir: "ZRZXR 000776 CV", created_at: "2026-08-20T09:00:00Z" }),
      b({ id: "doppia", numero_fir: "ZRZXR000776CV", created_at: "2026-09-01T09:00:00Z" }),
    ], BLOCCHI);
    const r = selezionaBozzeUsabili(c, new Set(), pool("FRVKM001504FV", "ZRZXR000776CV"));
    expect(r.map((x) => x.id)).toEqual(["vecchia", "nuova"]);
  });
});
