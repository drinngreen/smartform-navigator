import { beforeEach, describe, expect, it, vi } from "vitest";
import { upsertSoggetto } from "../../lib/anagraficaSync";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
}));

vi.mock("@/lib/supabaseClient", () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));

const input = {
  tenantId: "tenant-multy",
  ragioneSociale: "Azienda modificata",
  codiceFiscale: "CFNUOVO",
  contattoId: "contatto-stabile",
};

describe("salvataggio condiviso contatto e anagrafica", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rpc.mockResolvedValue({
      data: {
        azienda_id: "azienda-stabile",
        contatto_id: "contatto-stabile",
        categoria: "CLIENTE",
        ragione_sociale: "Azienda modificata",
      },
      error: null,
    });
    mocks.from.mockReturnValue({ update: mocks.update });
    mocks.update.mockReturnValue({ eq: mocks.eq });
    mocks.eq.mockResolvedValue({ error: null });
  });

  it("passa sempre il contatto in modifica alla funzione che mantiene lo stesso collegamento", async () => {
    const result = await upsertSoggetto(input);

    expect(mocks.rpc).toHaveBeenCalledWith(
      "upsert_soggetto_anagrafica",
      expect.objectContaining({ p_contatto_id: "contatto-stabile", p_codice_fiscale: "CFNUOVO" }),
    );
    expect(result.azienda_id).toBe("azienda-stabile");
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("aggiorna il codice SDI sulla stessa azienda restituita dal salvataggio", async () => {
    await upsertSoggetto({ ...input, codiceSdi: "ABC1234" });

    expect(mocks.from).toHaveBeenCalledWith("anagrafica_aziende_mp");
    expect(mocks.update).toHaveBeenCalledWith({ codice_destinatario: "ABC1234" });
    expect(mocks.eq).toHaveBeenCalledWith("id", "azienda-stabile");
  });

  it("non dichiara completato il salvataggio se il codice SDI non viene aggiornato", async () => {
    mocks.eq.mockResolvedValue({ error: new Error("salvataggio SDI negato") });

    await expect(upsertSoggetto({ ...input, codiceSdi: "ABC1234" })).rejects.toThrow("salvataggio SDI negato");
  });
});
