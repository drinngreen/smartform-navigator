import { beforeEach, describe, expect, it, vi } from "vitest";

const stato = vi.hoisted(() => ({ letture: [] as any[], errore: false }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    from(tabella: string) {
      const q: any = { tabella, filtri: [] as any[], da: undefined };
      for (const metodo of ["select", "eq", "in", "gte", "lt", "order"]) {
        q[metodo] = (...args: any[]) => { q.filtri.push([metodo, ...args]); return q; };
      }
      q.range = (da: number) => { q.da = da; return q; };
      q.then = (ok: any, ko: any) => {
        stato.letture.push(q);
        const candidata = (numero: string) => ({ id: numero, numero_fir: numero, status: "bozza", created_at: "2026-08-20", deleted_by_user: false });
        let data: any[] = [];
        if (tabella === "fir_forms" && q.da === 0) data = [candidata("FRVKM001311NC"), candidata("FRVKM001312XF"), candidata("FRVKM001313JP")];
        if (tabella === "registro_generale") data = [{ numero_formulario: "FRVKM001312XF" }];
        if (tabella === "fir_number_pool") data = ["FRVKM001311NC", "FRVKM001312XF", "FRVKM001313JP"].map(fir_number => ({ fir_number, status: "reserved" }));
        // Una pagina corta non significa che il numero successivo sia libero.
        if (tabella === "rentri_operazioni" && q.da === 0) data = [{ fir_numero_storico: "FRVKM001311NC" }];
        if (tabella === "rentri_operazioni" && q.da === 1) data = [{ fir_numero_storico: "FRVKM001313JP" }];
        return Promise.resolve({ data, error: tabella === "rentri_operazioni" && stato.errore ? new Error("lettura fallita") : null }).then(ok, ko);
      };
      return q;
    },
  },
}));

import { caricaBozzeUsabiliCartaceo } from "@/lib/bozzeUsabiliCartaceo";

describe("ricerca rapida bozze cartacee", () => {
  beforeEach(() => { stato.letture = []; stato.errore = false; });
  it("cerca per numero indicizzato solo le bozze non già escluse dai registri", async () => {
    await caricaBozzeUsabiliCartaceo("tenant", "multyproget");
    const storico = stato.letture.filter(q => q.tabella === "rentri_operazioni");
    expect(storico[0].filtri).toContainEqual(["in", "fir_numero_storico", ["FRVKM001311NC", "FRVKM001313JP"]]);
  });
  it("esclude anche il numero presente nella seconda pagina corta dello storico", async () => {
    expect(await caricaBozzeUsabiliCartaceo("tenant", "multyproget")).toEqual([]);
    expect(stato.letture.filter(q => q.tabella === "rentri_operazioni").map(q => q.da)).toEqual([0, 1, 2]);
  });
  it("non propone numeri non verificati se lo storico fallisce", async () => {
    stato.errore = true;
    await expect(caricaBozzeUsabiliCartaceo("tenant", "multyproget")).rejects.toThrow("lettura fallita");
  });
});