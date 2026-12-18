import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@/lib/supabaseClient", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));

import { azzeraCodaRentri, inviaOperazioneRentri, inviaOperazioneRentriCustom } from "@/lib/rentriVpsApi";

const ok = (extra: Record<string, unknown> = {}) => ({ data: { success: true, status: 200, data: {}, sent_to_bridge: true, ...extra }, error: null });
const get = (cliente: "multy" | "niyol", path: string, extra: Record<string, unknown> = {}) =>
  inviaOperazioneRentri({ cliente, tipo_operazione: "CUSTOM", rentri_method: "GET", rentri_path: path, payload: null, ...extra });

beforeEach(() => { invoke.mockReset(); azzeraCodaRentri(); });

describe("coda unica del browser verso il RENTRI", () => {
  it("60 letture lanciate insieme partono una alla volta, mai in raffica", async () => {
    let inVolo = 0; let massimo = 0;
    invoke.mockImplementation(async () => { inVolo++; massimo = Math.max(massimo, inVolo); await new Promise((r) => setTimeout(r, 1)); inVolo--; return ok(); });
    const esiti = await Promise.all(Array.from({ length: 60 }, (_, i) => get("niyol", `/formulari/v1.0/N${i}`)));
    expect(esiti.every((e) => e.success)).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(60);
    expect(massimo).toBe(1);
  });
  it("l'invio passa davanti alle letture manuali, che passano davanti a quelle periodiche", async () => {
    const ordine: string[] = [];
    invoke.mockImplementation(async (_n: string, o: { body: any }) => { ordine.push(o.body.rentri_path); await new Promise((r) => setTimeout(r, 1)); return ok(); });
    const tutte = [
      get("niyol", "/prima"),
      get("niyol", "/periodica", { background: true }),
      get("niyol", "/manuale"),
      inviaOperazioneRentri({ cliente: "niyol", tipo_operazione: "CUSTOM", rentri_method: "POST", rentri_path: "/invio", payload: {} }),
    ];
    await Promise.all(tutte);
    expect(ordine).toEqual(["/prima", "/invio", "/manuale", "/periodica"]);
  });
  it("dopo una sospensione le richieste in coda si fermano senza raggiungere il server; l'altra società continua", async () => {
    invoke.mockImplementation(async (_n: string, o: { body: any }) => o.body.cliente === "multy"
      ? { data: { success: false, status: 423, error_code: "RENTRI_LOCKED", error: "sospeso", origine_blocco: "sospensione", sent_to_bridge: false, data: { sospensione_manuale: true } }, error: null }
      : ok());
    const multy = await Promise.all(Array.from({ length: 40 }, (_, i) => get("multy", `/formulari/v1.0/M${i}`)));
    const niyol = await Promise.all(Array.from({ length: 3 }, (_, i) => get("niyol", `/formulari/v1.0/N${i}`)));
    expect(multy.every((e) => !e.success && e.status === 423 && e.sent_to_bridge === false)).toBe(true);
    expect(niyol.every((e) => e.success)).toBe(true);
    expect(invoke.mock.calls.filter((c) => c[1].body.cliente === "multy").length).toBe(1);
  });
  it("una richiesta fermata dal controllo centrale, un 429 o un 423 non vengono mai ripetuti da soli", async () => {
    for (const corpo of [
      { success: false, status: 429, error_code: "GATE_OCCUPATO", origine_blocco: "gate_locale", sent_to_bridge: false },
      { success: false, status: 503, error_code: "GATE_NON_DISPONIBILE", origine_blocco: "gate_non_disponibile", sent_to_bridge: false },
      { success: false, status: 429, error_code: "RATE_LIMITED", origine_blocco: "rentri_429", sent_to_bridge: true, retry_after_ms: 120000 },
      { success: false, status: 423, error_code: "RENTRI_LOCKED", origine_blocco: "rentri_423", sent_to_bridge: true },
    ]) {
      invoke.mockReset(); azzeraCodaRentri();
      invoke.mockResolvedValue({ data: corpo, error: null });
      const res = await inviaOperazioneRentriCustom("niyol", "GET", "/formulari/v1.0/X");
      expect(res.success).toBe(false);
      expect(invoke).toHaveBeenCalledTimes(1);
    }
  });
  it("una POST non viene mai ripetuta, nemmeno dopo un 502; l'esito incerto è dichiarato", async () => {
    invoke.mockResolvedValue({ data: { success: false, status: 504, error_code: "ESITO_INCERTO", error: "Esito non noto: verificare", esito_incerto: true, sent_to_bridge: true }, error: null });
    const res = await inviaOperazioneRentriCustom("niyol", "POST", "/formulari/v1.0", { numero_fir: "X" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ success: false, esito_incerto: true, userMessage: "Esito non noto: verificare" });
  });
  it("lettura dalla cache e ricevuta di un doppione sono dichiarate come tali", async () => {
    invoke.mockResolvedValueOnce(ok({ sent_to_bridge: false, da_cache: true, letto_il: "2026-12-18T10:00:00Z" }));
    expect(await get("niyol", "/a")).toMatchObject({ success: true, da_cache: true, sent_to_bridge: false, letto_il: "2026-12-18T10:00:00Z" });
    invoke.mockResolvedValueOnce(ok({ status: 202, sent_to_bridge: false, duplicato: true }));
    expect(await get("niyol", "/b")).toMatchObject({ success: true, status: 202, duplicato: true });
  });
});
