import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@/lib/supabaseClient", () => ({ supabase: {} }));

import {
  bozzeDaNotificare,
  prenotaControlloPromemoria,
  azzeraControlliPromemoria,
  MAX_PROMEMORIA_BOZZE,
  PAUSA_PROMEMORIA_MS,
} from "@/lib/notificheBozzeFir";

const bozza = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `b${i}`,
  numero_fir: `FRVKM ${i}`,
  created_at: "2026-12-16T08:00:00Z",
  tenant_id: null,
  ...extra,
});

describe("promemoria FIR in bozza (blocco pagina del 17/12/2026)", () => {
  beforeEach(() => azzeraControlliPromemoria());

  it("con 963 bozze prepara al massimo 20 promemoria", () => {
    const tante = Array.from({ length: 963 }, (_, i) => bozza(i));
    expect(bozzeDaNotificare(tante, new Set())).toHaveLength(MAX_PROMEMORIA_BOZZE);
    expect(MAX_PROMEMORIA_BOZZE).toBe(20);
  });

  it("salta le bozze già avvisate, i doppioni e i formulari con numero RENTRI", () => {
    const esito = bozzeDaNotificare(
      [bozza(1), bozza(1), bozza(2), bozza(3, { rentri: "FRVKM001671HF" }), bozza(4, { rentri: "  " })],
      new Set(["b2"]),
    );
    expect(esito.map((b) => b.id)).toEqual(["b1", "b4"]);
  });

  it("il controllo parte una sola volta ogni 30 minuti per utente", () => {
    const memoria = new Map<string, string>();
    const storage = { getItem: (k: string) => memoria.get(k) ?? null, setItem: (k: string, v: string) => void memoria.set(k, v) };
    const t0 = 1_800_000_000_000;
    expect(prenotaControlloPromemoria("u1", t0, storage)).toBe(true);
    expect(prenotaControlloPromemoria("u1", t0 + 1000, storage)).toBe(false);
    expect(prenotaControlloPromemoria("u2", t0 + 1000, storage)).toBe(true);
    // dopo un ricaricamento della pagina resta il blocco salvato nella scheda
    azzeraControlliPromemoria();
    expect(prenotaControlloPromemoria("u1", t0 + PAUSA_PROMEMORIA_MS - 1, storage)).toBe(false);
    expect(prenotaControlloPromemoria("u1", t0 + PAUSA_PROMEMORIA_MS, storage)).toBe(true);
  });
});

import { stessoUtente } from "@/hooks/useAuth";

describe("rinnovo della sessione", () => {
  it("lo stesso utente con dati invariati non fa ripartire le letture", () => {
    const u = { id: "u1", updated_at: "2026-12-17T10:00:00Z", email: "a@b.it" };
    expect(stessoUtente(u, { ...u })).toBe(true);
    expect(stessoUtente(u, { ...u, updated_at: "2026-12-17T11:00:00Z" })).toBe(false);
    expect(stessoUtente(u, { ...u, id: "u2" })).toBe(false);
    expect(stessoUtente(u, null)).toBe(false);
    expect(stessoUtente(null, null)).toBe(true);
  });
});
