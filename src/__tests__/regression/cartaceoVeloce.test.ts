import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  vidima: vi.fn(), qr: vi.fn(), rpc: vi.fn(), insert: vi.fn(), update: vi.fn(),
  riga: { status: "bozza", form_data: { numero_fir: "X" } } as any,
}));
vi.mock("@/lib/rentriVpsApi", () => ({ vidimaFIRAsync: m.vidima }));
vi.mock("@/lib/firPrintDecorations", () => ({ resolveFirQrDataUrl: m.qr }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "utente-1" } } }) },
    rpc: m.rpc,
    from: (tabella: string) => ({
      insert: (r: unknown) => m.insert(tabella, r),
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: m.riga, error: null }) }) }),
      update: (r: unknown) => ({ eq: async () => m.update(tabella, r) }),
    }),
  },
}));

import { NumeroVidimatoNonAperto, vidimaEApriCartaceo } from "@/lib/cartaceoVeloce";

const NIYOL = "819c783e-78dd-4080-8265-802e75b0d813";
const MULTY = "77ec9a3d-602e-438f-97bf-1c69abd8f691";

describe("cartacei veloci: vidima sul momento e apre il formulario", () => {
  beforeEach(() => {
    for (const f of [m.vidima, m.qr, m.rpc, m.insert, m.update]) f.mockReset();
    m.riga = { status: "bozza", form_data: { numero_fir: "X" } };
    m.insert.mockResolvedValue({ error: null });
    m.update.mockResolvedValue({ error: null });
    m.rpc.mockResolvedValue({ data: "bozza-1", error: null });
    m.qr.mockResolvedValue("data:image/png;base64,UVI=");
  });

  it("vidima un solo numero, lo salva nel serbatoio, crea il cartaceo e restituisce il QR ufficiale", async () => {
    m.vidima.mockResolvedValue({ numeri: ["BPJMG 000618 AA"], pending: false, partial: false });
    const r = await vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "BPJMG" });
    expect(m.vidima).toHaveBeenCalledOnce();
    expect(m.vidima.mock.calls[0].slice(0, 4)).toEqual(["niyol", 1, "BPJMG", "OP2501SXW021767-TO0001"]);
    expect(m.insert).toHaveBeenCalledWith("fir_number_pool", expect.objectContaining({ fir_number: "BPJMG 000618 AA", societa_id: "niyol", status: "available" }));
    expect(m.rpc).toHaveBeenCalledWith("create_manual_fir_draft_for_tenant", { p_user_id: "utente-1", p_tenant_id: NIYOL, p_numero_fir: "BPJMG 000618 AA" });
    expect(m.update).toHaveBeenCalledWith("fir_forms", { form_data: { numero_fir: "X", formato_fir: "cartaceo" } });
    expect(m.qr).toHaveBeenCalledWith("BPJMG 000618 AA", "niyol");
    expect(r).toEqual({ draftId: "bozza-1", numero: "BPJMG 000618 AA", qr: "data:image/png;base64,UVI=" });
  });

  it("il blocco dipendenti Multy si vidima senza unità locale", async () => {
    m.vidima.mockResolvedValue({ numeri: ["FRVKM 001675 AA"], pending: false, partial: false });
    await vidimaEApriCartaceo({ tenantId: MULTY, mnContext: "multyproget", blocco: "FRVKM" });
    expect(m.vidima.mock.calls[0].slice(0, 4)).toEqual(["multy", 1, "FRVKM", undefined]);
  });

  it("senza numero dal RENTRI non crea nulla", async () => {
    m.vidima.mockResolvedValue({ numeri: [], pending: false, partial: false });
    await expect(vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "BPJMG" })).rejects.toThrow("nessun formulario creato");
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("un blocco di un'altra società non parte nemmeno", async () => {
    await expect(vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "ZRZXR" })).rejects.toThrow("non appartiene");
    expect(m.vidima).not.toHaveBeenCalled();
  });

  it("se il formulario non si apre il numero vidimato resta nel serbatoio e viene indicato", async () => {
    m.vidima.mockResolvedValue({ numeri: ["BPJMG 000619 BB"], pending: false, partial: false });
    m.rpc.mockResolvedValue({ data: null, error: { message: "Non autorizzato" } });
    const errore = await vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "BPJMG" }).catch((e) => e);
    expect(errore).toBeInstanceOf(NumeroVidimatoNonAperto);
    expect(errore.numero).toBe("BPJMG 000619 BB");
    expect(m.insert).toHaveBeenCalledOnce();
  });

  it("un numero già usato per un formulario inviato non diventa cartaceo", async () => {
    m.vidima.mockResolvedValue({ numeri: ["BPJMG 000620 CC"], pending: false, partial: false });
    m.riga = { status: "bozza", form_data: { rentri_fir_id: "abc" } };
    await expect(vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "BPJMG" })).rejects.toThrow("già stato usato");
    expect(m.update).not.toHaveBeenCalled();
  });

  it("senza QR dal RENTRI il formulario si apre comunque, senza QR inventato", async () => {
    m.vidima.mockResolvedValue({ numeri: ["BPJMG 000621 DD"], pending: false, partial: false });
    m.qr.mockResolvedValue(null);
    const r = await vidimaEApriCartaceo({ tenantId: NIYOL, mnContext: "niyol", blocco: "BPJMG" });
    expect(r.qr).toBeNull();
    expect(r.draftId).toBe("bozza-1");
  });
});
