import { describe, expect, it } from "vitest";
import { payloadRentriDaBozza } from "@/lib/rentriPayloadDaBozza";

// La scheda «Bozze» invia rileggendo la riga salvata: il conducente scritto nel
// formulario standard sta in trasportatore_conducente e deve arrivare al RENTRI.
describe("Invio dalla scheda Bozze: conducente letto dalla bozza salvata", () => {
  it("nome e cognome, targa, data e ora arrivano nel payload", async () => {
    const payload = await payloadRentriDaBozza("multy", {
      id: "x", status: "bozza", numero_fir: "FRVKM 001672 NZ",
      produttore_codice_fiscale: "12347770013", produttore_denominazione: "MULTY PROGET S.R.L.",
      produttore_indirizzo: "VIA RIVAROSSA 18/20 - 10060 Piscina (TO)",
      destinatario_denominazione: "LA ROCCA S.R.L.", codice_eer: "170407", quantita: 500, unita_misura: "kg",
      trasportatore_conducente: "HADOVIC DANIEL", trasportatore_targa_automezzo: "CF270EN",
      data_partenza: "2026-12-17T00:00:00+00:00",
      form_data: { trasportatore_nome_autista: "HADOVIC DANIEL", ora_inizio_trasporto: "11:30", destinatario_n_aut_comunicazione: "AUT-2", destinatario_tipo: "AIA" },
    } as any) as any;
    const t = payload.dati_partenza.dati_trasporto_partenza;
    expect(t.conducente).toEqual({ nome: "HADOVIC", cognome: "DANIEL" });
    expect(t.targa_automezzo).toBe("CF270EN");
    expect(String(t.data_ora_inizio_trasporto)).toContain("2026-12-17T11:30");
  });
});
