import { describe, expect, it } from "vitest";
import { cercaComuni, parseComuni, province, trovaComune } from "@/lib/comuniCerca";
import { COMUNI_TESTO } from "@/data/comuniElenco";

const elenco = parseComuni(COMUNI_TESTO);
describe("comuni per gli indirizzi dei formulari", () => {
  it("has all the Italian comuni with province and CAP", () => {
    expect(elenco.length).toBeGreaterThan(7800);
    const t = trovaComune(elenco, "Paderno Dugnano"); expect(t?.sigla).toBe("MI"); expect(t?.cap.length).toBeGreaterThan(0);
  });
  it("finds by the beginning of the name, by part of it, inside a province, and by CAP", () => {
    expect(cercaComuni(elenco, "alpign")[0]?.nome).toBe("Alpignano");
    expect(cercaComuni(elenco, "dugnano").some((c) => c.nome === "Paderno Dugnano")).toBe(true);
    expect(cercaComuni(elenco, "san", "TO").every((c) => c.sigla === "TO")).toBe(true);
    expect(cercaComuni(elenco, "10091").some((c) => c.nome === "Alpignano")).toBe(true);
    expect(cercaComuni(elenco, "")).toEqual([]);
  });
  it("lists the provinces once each", () => { const p = province(elenco); expect(p.length).toBeGreaterThan(100); expect(new Set(p.map((x) => x.sigla)).size).toBe(p.length); });
});
