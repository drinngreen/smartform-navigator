import { describe, expect, it } from "vitest";
import { statoCollegamentoRentri } from "@/lib/rentriStatoCollegamento";

describe("stato del collegamento RENTRI in console", () => {
  it("la sospensione Multy non è mostrata come bridge offline", () => {
    expect(statoCollegamentoRentri({ success: false, status: 423, errorCode: "RENTRI_LOCKED", data: { sospensione_manuale: true } })).toBe("sospeso");
  });
  it("il blocco deciso dal RENTRI non è un guasto di rete", () => {
    expect(statoCollegamentoRentri({ success: false, status: 423, errorCode: "RENTRI_LOCKED", data: {} })).toBe("bloccato");
  });
  it("una risposta riuscita è online, il servizio irraggiungibile è offline", () => {
    expect(statoCollegamentoRentri({ success: true, status: 200 })).toBe("online");
    expect(statoCollegamentoRentri({ success: false, status: 503, errorCode: "BRIDGE_UNAVAILABLE" })).toBe("offline");
    expect(statoCollegamentoRentri(null)).toBe("offline");
  });
});
