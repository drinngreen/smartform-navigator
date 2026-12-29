import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuovoSoggettoDialog } from "@/components/fir/NuovoSoggettoDialog";
import { TIPI_AUTORIZZAZIONE_UFFICIALI } from "@/data/tipiAutorizzazione";

const mocks = vi.hoisted(() => ({ upsert: vi.fn(), dettagli: vi.fn(), error: vi.fn() }));
vi.mock("@/lib/anagraficaSync", () => ({ CATEGORIE_SOGGETTO: ["PRODUTTORE"], upsertSoggetto: mocks.upsert }));
vi.mock("@/lib/anagraficaAutoRegistrazione", () => ({ registraDettagliSoggetto: mocks.dettagli }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: mocks.error } }));
vi.mock("@/lib/supabaseClient", () => ({ supabase: { from: () => {
  const q: any = { select: () => q, eq: () => q, limit: () => q, ilike: () => q, or: () => q, then: (resolve: any) => resolve({ data: [], error: null }) };
  return q;
} } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });
const mount = (tenantId = "tenant-niyol", onCreated = vi.fn()) => {
  mocks.upsert.mockResolvedValue({ azienda_id: "azienda", contatto_id: "contatto" });
  mocks.dettagli.mockResolvedValue(undefined);
  render(<QueryClientProvider client={new QueryClient()}><NuovoSoggettoDialog open onOpenChange={() => {}} tenantId={tenantId} categoriaIniziale="PRODUTTORE" onCreated={onCreated} /></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Denominazione *"), { target: { value: "Ditta" } });
  return onCreated;
};
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("dettagli della scheda anagrafica nel formulario", () => {
  it.each(["tenant-niyol", "tenant-multy"])("conserva cantiere, tipo e data e li restituisce al formulario di %s", async (tenant) => {
    const created = mount(tenant);
    fill("Autorizzazioni", "AUT-29");
    fill("Tipo di autorizzazione", TIPI_AUTORIZZAZIONE_UFFICIALI[0].testo);
    fill("Data di autorizzazione", "2026-12-29");
    fill("Indirizzo cantiere", "Via Roma 10");
    fill("Comune cantiere", "Torino");
    fill("CAP cantiere", "10100");
    fireEvent.click(screen.getByRole("button", { name: "Salva e compila" }));
    await waitFor(() => expect(created).toHaveBeenCalled());
    expect(mocks.dettagli).toHaveBeenCalledWith({ id: "azienda", ragione_sociale: "Ditta" }, tenant, expect.objectContaining({
      cantiere: expect.objectContaining({ indirizzo: "Via Roma 10", cap: "10100" }),
      autorizzazione: { ruolo: "PRODUTTORE", numero: "AUT-29", tipo: TIPI_AUTORIZZAZIONE_UFFICIALI[0].testo, data: "2026-12-29" },
    }));
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ tipoAutorizzazione: TIPI_AUTORIZZAZIONE_UFFICIALI[0].testo, cantiere: expect.objectContaining({ comune: "Torino" }) }));
  });
  it("non perde silenziosamente un cantiere privo di indirizzo", async () => {
    mount(); fill("Comune cantiere", "Torino");
    fireEvent.click(screen.getByRole("button", { name: "Salva e compila" }));
    expect(mocks.error).toHaveBeenCalledWith("Scrivi l'indirizzo del cantiere");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
  it("non perde silenziosamente il tipo scelto quando manca il numero", () => {
    mount(); fill("Tipo di autorizzazione", TIPI_AUTORIZZAZIONE_UFFICIALI[0].testo);
    fireEvent.click(screen.getByRole("button", { name: "Salva e compila" }));
    expect(mocks.error).toHaveBeenCalledWith("Scrivi il numero dell'autorizzazione");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});