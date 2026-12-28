/**
 * Finestra di stampa dei formulari.
 *
 * Va aperta SUBITO al clic, prima di qualsiasi lettura: se la finestra viene chiesta
 * dopo un'attesa (salvataggio, lettura del modello, tentativo del QR) il browser la
 * tratta come popup e la blocca. Se il browser la blocca comunque, si stampa dalla
 * pagina corrente con un riquadro nascosto, senza chiedere di abilitare i popup.
 *
 * La stampa parte solo quando tutte le pagine del modulo sono caricate: un'attesa a
 * tempo fisso mandava in stampa fogli bianchi quando le immagini arrivavano dopo.
 */

export const ATTESA_PAGINE_MODULO_MS = 30_000;

const STILE_STAMPA = "@media print{@page{margin:5mm;size:A4;}body{margin:0;}}body{margin:0;padding:0;}";

export interface FinestraStampa {
  /** false = popup bloccati: la stampa parte dalla pagina corrente. */
  readonly inNuovaScheda: boolean;
  /** Scrive il documento, attende le pagine del modulo e apre la stampa. */
  stampa(corpoHtml: string, titolo: string): Promise<void>;
  /** Da chiamare se la stampa viene annullata: non lascia schede vuote aperte. */
  chiudi(): void;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Si risolve quando tutte le immagini del documento sono caricate; errore se una manca. */
export function attendiImmagini(doc: Document, maxMs = ATTESA_PAGINE_MODULO_MS): Promise<void> {
  const immagini = Array.from((doc as any)?.images ?? []) as HTMLImageElement[];
  const caricata = (i: HTMLImageElement) => i.complete && i.naturalWidth > 0;
  return new Promise<void>((resolve, reject) => {
    let chiuso = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fine = (errore?: Error) => {
      if (chiuso) return;
      chiuso = true;
      if (timer) clearTimeout(timer);
      if (errore) reject(errore); else resolve();
    };
    const mancante = () => fine(new Error("le pagine del modulo ufficiale non si sono caricate. Controlla la connessione e riprova"));
    const controlla = () => { if (immagini.every(caricata)) fine(); };
    if (immagini.some((i) => i.complete && i.naturalWidth === 0)) { mancante(); return; }
    timer = setTimeout(mancante, maxMs);
    immagini.forEach((i) => {
      i.addEventListener("load", controlla);
      i.addEventListener("error", mancante);
    });
    controlla();
  });
}

/** Apre la finestra di stampa. Chiamare in modo sincrono nel gestore del clic. */
export function apriFinestraStampa(): FinestraStampa {
  let scheda: Window | null = null;
  try { scheda = window.open("", "_blank"); } catch { scheda = null; }
  let riquadro: HTMLIFrameElement | null = null;

  if (scheda) {
    try {
      scheda.document.title = "Preparazione del formulario…";
      if (scheda.document.body) scheda.document.body.textContent = "Preparazione del formulario…";
    } catch { /* solo un segnaposto */ }
  } else {
    riquadro = document.createElement("iframe");
    riquadro.setAttribute("aria-hidden", "true");
    riquadro.setAttribute("data-finestra-stampa", "");
    riquadro.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;";
    document.body.appendChild(riquadro);
  }

  const rimuoviRiquadro = () => { riquadro?.remove(); riquadro = null; };
  let stampaAvviata = false;

  return {
    inNuovaScheda: Boolean(scheda),
    async stampa(corpoHtml, titolo) {
      const bersaglio = scheda ?? riquadro?.contentWindow ?? null;
      if (!bersaglio || (scheda && scheda.closed)) {
        throw new Error("la finestra di stampa è stata chiusa prima del termine. Riprova");
      }
      const doc = bersaglio.document;
      doc.write(`<html><head><title>${escapeHtml(titolo)}</title><style>${STILE_STAMPA}</style></head><body>${corpoHtml}</body></html>`);
      doc.close();
      await attendiImmagini(doc);
      if (riquadro) {
        bersaglio.addEventListener?.("afterprint", rimuoviRiquadro);
        setTimeout(rimuoviRiquadro, 10 * 60_000);
      }
      stampaAvviata = true;
      bersaglio.focus?.();
      bersaglio.print();
    },
    chiudi() {
      // Una stampa già avviata resta aperta: un errore successivo non deve toglierla all'operatore.
      if (stampaAvviata) return;
      try { scheda?.close?.(); } catch { /* già chiusa */ }
      rimuoviRiquadro();
    },
  };
}
