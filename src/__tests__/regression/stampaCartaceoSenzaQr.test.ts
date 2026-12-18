import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ qr: vi.fn(), write: vi.fn(), open: vi.fn() }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => ({ select: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { fields: [{ id: "p", name: "denominazione produttore", page: 1, x: 10, y: 10, width: 35, height: 2, type: "short_text" }] } }) }) }) }) }) } }));
vi.mock("@/components/fir/FIRAlternativeForm", () => ({ buildDraftFieldValues: () => ({ p: "PRODUTTORE TEST" }), isNumeroFirFieldName: () => false }));
vi.mock("@/lib/firPrintDecorations", async (original) => ({ ...(await original<object>()), resolveFirQrDataUrl: mocks.qr }));

import { printOfficialFir } from "@/lib/firOfficialPrint";

describe("cartacei con e senza QR RENTRI", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.write.mockClear();
    mocks.qr.mockReset();
    vi.spyOn(window, "open").mockReturnValue({ document: { write: mocks.write, close: vi.fn() }, print: vi.fn() } as any);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const options = { draft: { numero_fir: "FRVKM 001309 BD" }, cliente: "multy", allowWithoutQr: true };
  it("stampa senza QR se RENTRI non lo restituisce, senza attestare la vidimazione", async () => {
    mocks.qr.mockResolvedValue(null);
    const avviso = vi.fn();
    expect(await printOfficialFir({ ...options, onMissingQr: avviso })).toBe(true);
    expect(avviso).toHaveBeenCalledOnce();
    expect(mocks.write.mock.calls[0][0]).toContain("Stampa senza QR RENTRI — vidimazione non verificata");
    expect(mocks.write.mock.calls[0][0]).not.toContain('alt="QR RENTRI');
    expect(mocks.write.mock.calls[0][0]).not.toContain("Vid.Virt.");
  });
  it("stampa il QR ufficiale quando il collegamento lo restituisce", async () => {
    mocks.qr.mockResolvedValue("data:image/png;base64,UVI=");
    expect(await printOfficialFir(options)).toBe(true);
    expect(mocks.write.mock.calls[0][0]).toContain('alt="QR RENTRI FRVKM 001309 BD"');
    expect(mocks.write.mock.calls[0][0]).toContain("Vid.Virt.");
  });
  it("non allenta il blocco della stampa digitale senza QR", async () => {
    mocks.qr.mockResolvedValue(null);
    await expect(printOfficialFir({ ...options, allowWithoutQr: false })).rejects.toThrow("QR ufficiale RENTRI non disponibile");
    expect(mocks.write).not.toHaveBeenCalled();
  });
});