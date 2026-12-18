/**
 * Stato del collegamento RENTRI mostrato nelle console.
 * Distingue il servizio non raggiungibile (rete) dalla sospensione chiesta
 * dall'ufficio e dal blocco deciso dal RENTRI: non sono guasti di rete.
 */
export type StatoCollegamentoRentri = "online" | "sospeso" | "bloccato" | "offline";

type RispostaMinima = {
  success?: boolean;
  status?: number;
  errorCode?: string | null;
  data?: unknown;
} | null | undefined;

export function statoCollegamentoRentri(res: RispostaMinima): StatoCollegamentoRentri {
  if (res?.success) return "online";
  const data = res?.data as Record<string, unknown> | null | undefined;
  if (data?.sospensione_manuale === true) return "sospeso";
  if (res?.status === 423 || res?.errorCode === "RENTRI_LOCKED") return "bloccato";
  return "offline";
}

export const ETICHETTA_COLLEGAMENTO_RENTRI: Record<StatoCollegamentoRentri, string> = {
  online: "Online",
  sospeso: "Sospeso su richiesta (la rete funziona)",
  bloccato: "Bloccato dal RENTRI (la rete funziona)",
  offline: "Offline",
};

export const COLORE_COLLEGAMENTO_RENTRI: Record<StatoCollegamentoRentri, string> = {
  online: "bg-green-400 animate-pulse",
  sospeso: "bg-orange-400",
  bloccato: "bg-orange-400",
  offline: "bg-red-500",
};
