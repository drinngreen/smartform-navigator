import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfermaFormularioRegistro } from "@/components/rentri/ConfermaFormularioRegistro";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MULTY_TENANT, NIYOL_TENANT } from "@/lib/rentriFirGiacenze";

const mocks = vi.hoisted(() => ({
  detail: vi.fn(), invoke: vi.fn(), multyWrite: vi.fn(), niyolWrite: vi.fn(),
  state: vi.fn().mockResolvedValue(new Map()), invalidate: vi.fn(),
}));
vi.mock("@/lib/rentriVpsApi", () => ({ dettaglioFormularioRentri: mocks.detail }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { functions: { invoke: mocks.invoke } } }));
vi.mock("@/lib/rentriFirGiacenze", async (original) => ({
  ...await original<typeof import("@/lib/rentriFirGiacenze")>(),
  leggiStatoRegistro: mocks.state, leggiStatoRegistroNiyol: mocks.state,
  registraFirInGiacenze: mocks.multyWrite, registraFirInRegistroNiyol: mocks.niyolWrite,
}));

const detail = (date = "2026-09-23", external = false) => ({
  success: true, data: {
    numero_fir: "ZRZXR 000974 BL",
    dati_partenza: {
      data_emissione: date, rifiuto: { codice_eer: "170407" },
      produttore: { codice_fiscale: "12347770013", denominazione: "MULTY",
        ...(external ? { luogo_produzione: { indirizzo: "Via Capri", citta: { comune_id: "001221" } } } : {}),
      },
      destinatario: { codice_fiscale: "00470790015" },
      trasportatore: { codice_fiscale: "09879800010" },
    },
    dati_accettazione: { data_ora_arrivo: `${date}T12:00:00Z`, quantita_accettata: { valore: 1000, unita_misura: "kg" } },
  },
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const mount = (tenantId = MULTY_TENANT) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><ConfermaFormularioRegistro numeroFir="ZRZXR 000974 BL" tenantId={tenantId} /></QueryClientProvider>);
const open = async (tenantId = NIYOL_TENANT) => {
  mount(tenantId);
  fireEvent.click(screen.getAllByRole("button")[0]);
  await waitFor(() => expect(mocks.state).toHaveBeenCalled());
};
const confirm = async () => {
  const buttons = screen.getByRole("dialog").querySelectorAll("button");
  // The explicit confirmation precedes the dialog's close icon.
  const action = Array.from(buttons).find((b) => b.textContent?.startsWith("Conferma"));
  if (!action) throw new Error("No confirmation available");
  fireEvent.click(action);
};

describe("Conferma automatica digitale Multy senza intervento dell’operatore", () => {
  it("all’apertura verifica e conferma tramite il servizio, senza vecchia scrittura client", async () => {
    mocks.invoke.mockResolvedValue({ data: { success: true, risultati: [{ stato: "registrato", motivo: "Chiusura firmata verificata" }] } });
    mount();
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("rentri-fir-auto", { body: { scan: false, numero_fir: "ZRZXR 000974 BL" } }));
    await waitFor(() => expect(screen.getByText("Chiusura firmata verificata")).toBeVisible());
    expect(mocks.multyWrite).not.toHaveBeenCalled();
    expect(mocks.detail).not.toHaveBeenCalled();
  });
  it("21/09 viene escluso dal servizio, non registra dal client", async () => {
    mocks.invoke.mockResolvedValue({ data: { success: true, risultati: [{ stato: "escluso", motivo: "Date protette" }] } });
    mount(); await waitFor(() => expect(screen.getByText("Date protette")).toBeVisible());
    expect(mocks.multyWrite).not.toHaveBeenCalled();
  });
  it("cantiere esterno mantiene l’esito senza giacenze del servizio", async () => {
    mocks.invoke.mockResolvedValue({ data: { success: true, risultati: [{ stato: "registrato", motivo: "Cantiere diverso, solo registro", incide_giacenze: false }] } });
    mount(); await waitFor(() => expect(screen.getByText("Cantiere diverso, solo registro")).toBeVisible());
    expect(mocks.multyWrite).not.toHaveBeenCalled();
  });
  it("errore RENTRI non attiva una registrazione alternativa locale", async () => {
    mocks.invoke.mockResolvedValue({ error: new Error("Offline") });
    mount(); await waitFor(() => expect(mocks.invoke).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText("Controllo automatico RENTRI non riuscito")).toBeVisible());
    expect(mocks.multyWrite).not.toHaveBeenCalled();
  });
  it("Niyol conserva il proprio registro separato e la conferma manuale", async () => {
    mocks.detail.mockResolvedValue(detail());
    await open(NIYOL_TENANT); await confirm();
    await waitFor(() => expect(mocks.niyolWrite).toHaveBeenCalledTimes(1));
    expect(mocks.multyWrite).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.niyolWrite.mock.calls[0][0].kg_accettati).toBe(1000);
  });
  it("Niyol ferma dati cambiati fra anteprima e conferma", async () => {
    mocks.detail.mockResolvedValueOnce(detail()).mockResolvedValueOnce(detail("2026-09-24"));
    await open(NIYOL_TENANT); await confirm();
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledTimes(2));
    expect(mocks.niyolWrite).not.toHaveBeenCalled();
  });
});
