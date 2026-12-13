import { describe, expect, it } from "vitest";
import { chiaveNome, completezza, giaPresenti, trovaDoppioni } from "@/lib/ditteDoppioni";

const d = (id: string, ragione_sociale: string, partita_iva = "", extra: Record<string, string> = {}) => ({ id, ragione_sociale, partita_iva, ...extra });
describe("doppioni nell'archivio ditte", () => {
  it("reads the same name written in different ways", () => {
    expect(chiaveNome("D.B.S.ROTTAMI SRL")).toBe(chiaveNome("DBS ROTTAMI S.r.l."));
    expect(chiaveNome("RIVA S.R.L.")).toBe(chiaveNome("Riva srl"));
    expect(chiaveNome("TRASMAL s.u.r.l.")).toBe("trasmal");
  });
  it("groups by VAT number and by name, keeping companies with different VAT numbers apart", () => {
    const g = trovaDoppioni([d("1", "RIVA SRL", "04760110017"), d("2", "RIVA S.R.L.", "04760110017", { email: "a@b.it", citta: "Torino" }), d("3", "BM METALLI", "08415240012"), d("4", "BM METALLI SRL", "03628480984"), d("5", "LA ROCCA SRL"), d("6", "LA ROCCA S.R.L.", "08768060017")]);
    expect(g.map((x) => x.ditte.map((y) => y.id).sort().join()).sort()).toEqual(["1,2", "5,6"]);
    expect(g.find((x) => x.ditte.some((y) => y.id === "1"))!.tenere).toBe("2"); // the more complete card is the one to keep
  });
  it("warns before saving a company that already exists", () => {
    const tutte = [d("1", "ECO BAT SRL", "11741140153")];
    expect(giaPresenti(d("x", "Eco Bat S.r.l."), tutte).map((x) => x.id)).toEqual(["1"]);
    expect(giaPresenti(d("x", "Altra ditta", "11741140153"), tutte).map((x) => x.id)).toEqual(["1"]);
    expect(giaPresenti(d("x", "Nuova srl"), tutte)).toEqual([]);
  });
  it("measures how complete a card is", () => { expect(completezza(d("1", "X"))).toBeLessThan(completezza(d("2", "X", "1", { email: "e", citta: "c" }))); });
});
