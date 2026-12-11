import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { supabase } from "@/lib/supabaseClient";

vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    auth: {
      onAuthStateChange: vi.fn(),
      getSession: vi.fn(),
    },
    from: vi.fn(),
    rpc: vi.fn(),
  },
}));

type AuthCallback = (event: string, session: any) => void;
let authCallback: AuthCallback;

function StatoAccesso() {
  const { isLoading, isRoleReady, user, role } = useAuth();
  return (
    <div data-testid="stato-accesso">
      {isLoading || !isRoleReady ? "caricamento" : "pronto"}|{user?.id ?? "anonimo"}|{role ?? "nessun-ruolo"}
    </div>
  );
}

function queryPerTabella(tabella: string) {
  const builder = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: tabella === "profiles"
        ? { user_id: "utente-prova", nome: "Mario", cognome: "Rossi" }
        : { role: "user" },
      error: null,
    }),
  };
  return builder;
}

describe("avvio della sessione", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
      authCallback = callback as AuthCallback;
      return { data: { subscription: { unsubscribe: vi.fn() } } } as any;
    });
    // Riproduce il blocco: la seconda lettura non risponde mai.
    vi.mocked(supabase.auth.getSession).mockReturnValue(new Promise(() => {}) as any);
    vi.mocked(supabase.from).mockImplementation((tabella) => queryPerTabella(tabella) as any);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sblocca la pagina da INITIAL_SESSION anche se getSession resta in attesa", async () => {
    render(<AuthProvider><StatoAccesso /></AuthProvider>);
    expect(screen.getByTestId("stato-accesso")).toHaveTextContent("caricamento");

    const sessione = {
      access_token: "sessione-prova",
      user: { id: "utente-prova", email: "utente@example.com" },
    };
    await act(async () => {
      authCallback("INITIAL_SESSION", sessione);
      authCallback("SIGNED_IN", sessione);
    });

    await waitFor(() => {
      expect(screen.getByTestId("stato-accesso")).toHaveTextContent("pronto|utente-prova|user");
    }, { timeout: 500 });
    expect(vi.mocked(supabase.from).mock.calls.filter(([tabella]) => String(tabella) === "profiles")).toHaveLength(1);
    // La presenza online può leggere la sessione in background: il requisito
    // è che quell'attesa non trattenga più il caricamento della pagina.
  });

  it("mostra subito l'accesso quando INITIAL_SESSION non contiene un utente", async () => {
    render(<AuthProvider><StatoAccesso /></AuthProvider>);

    await act(async () => {
      authCallback("INITIAL_SESSION", null);
    });

    expect(screen.getByTestId("stato-accesso")).toHaveTextContent("pronto|anonimo|nessun-ruolo");
    expect(supabase.auth.getSession).not.toHaveBeenCalled();
  });

  it("non segnala timeout quando profilo e ruolo hanno già risposto", async () => {
    vi.useFakeTimers();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<AuthProvider><StatoAccesso /></AuthProvider>);

    await act(async () => {
      authCallback("INITIAL_SESSION", {
        access_token: "sessione-prova",
        user: { id: "utente-prova", email: "utente@example.com" },
      });
    });
    expect(screen.getByTestId("stato-accesso")).toHaveTextContent("pronto|utente-prova|user");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    expect(warning).not.toHaveBeenCalled();
  });
});
