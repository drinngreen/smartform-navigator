import { describe, expect, it } from "vitest";
import { statoCollegamentoRentri, COLORE_COLLEGAMENTO_RENTRI } from "@/lib/rentriStatoCollegamento";

describe("stato del collegamento RENTRI in console", () => {
  it("il pallino rete è verde durante sospensione o blocco RENTRI, rosso solo offline", () => {
    expect(COLORE_COLLEGAMENTO_RENTRI.sospeso).toBe("bg-green-400");
    expect(COLORE_COLLEGAMENTO_RENTRI.bloccato).toBe("bg-green-400");
    expect(COLORE_COLLEGAMENTO_RENTRI.offline).toBe("bg-red-500");
  });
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
