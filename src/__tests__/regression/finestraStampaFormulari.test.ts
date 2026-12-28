import { afterEach, describe, expect, it, vi } from "vitest";
import { apriFinestraStampa, attendiImmagini } from "@/lib/finestraStampa";

/** Immagine finta: in prova nessuna immagine si carica davvero. */
function immagine() {
  const img = document.createElement("img");
  const stato = { complete: false, naturalWidth: 0 };
  Object.defineProperty(img, "complete", { get: () => stato.complete });
  Object.defineProperty(img, "naturalWidth", { get: () => stato.naturalWidth });
  return {
    img,
    carica() { stato.complete = true; stato.naturalWidth = 1655; img.dispatchEvent(new Event("load")); },
    fallisci() { stato.complete = true; img.dispatchEvent(new Event("error")); },
  };
}
const giro = () => new Promise((r) => setTimeout(r, 0));

describe("finestra di stampa dei formulari", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = ""; });

  it("non manda in stampa finché tutte le pagine del modulo non sono caricate", async () => {
    const pagine = [immagine(), immagine(), immagine()];
    const print = vi.fn();
    const scheda = { document: { write: vi.fn(), close: vi.fn(), images: pagine.map((p) => p.img) }, print, focus: vi.fn(), close: vi.fn(), closed: false };
    vi.spyOn(window, "open").mockReturnValue(scheda as any);

    const finestra = apriFinestraStampa();
    expect(finestra.inNuovaScheda).toBe(true);
    const stampa = finestra.stampa("<div>pagine</div>", "FIR FRVKM 001309 BD");
    pagine[0].carica(); pagine[1].carica();
    await giro();
    expect(print).not.toHaveBeenCalled();
    pagine[2].carica();
    await stampa;
    expect(print).toHaveBeenCalledOnce();
    expect(scheda.document.write.mock.calls[0][0]).toContain("<div>pagine</div>");
  });

  it("con i popup bloccati stampa dalla pagina corrente invece di fermarsi", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const finestra = apriFinestraStampa();
    expect(finestra.inNuovaScheda).toBe(false);
    const riquadro = document.querySelector("iframe[data-finestra-stampa]") as HTMLIFrameElement;
    expect(riquadro).not.toBeNull();
    const print = vi.fn();
    (riquadro.contentWindow as any).print = print;
    await finestra.stampa("<p>FORMULARIO</p>", "FIR 1");
    expect(print).toHaveBeenCalledOnce();
    expect(riquadro.contentDocument?.body.textContent).toContain("FORMULARIO");
  });

  it("una pagina del modulo mancante dà errore, non un foglio bianco", async () => {
    const pagina = immagine();
    const attesa = attendiImmagini({ images: [pagina.img] } as any);
    pagina.fallisci();
    await expect(attesa).rejects.toThrow("non si sono caricate");
  });

  it("pagine che non arrivano mai: errore allo scadere dell'attesa", async () => {
    vi.useFakeTimers();
    const attesa = attendiImmagini({ images: [immagine().img] } as any, 30_000);
    const esito = expect(attesa).rejects.toThrow("non si sono caricate");
    await vi.advanceTimersByTimeAsync(30_000);
    await esito;
  });

  it("annullare prima della stampa chiude la scheda; dopo la stampa resta aperta", async () => {
    const close = vi.fn();
    const scheda = () => ({ document: { write: vi.fn(), close: vi.fn(), images: [] }, print: vi.fn(), focus: vi.fn(), close, closed: false });
    vi.spyOn(window, "open").mockReturnValue(scheda() as any);
    apriFinestraStampa().chiudi();
    expect(close).toHaveBeenCalledOnce();
    const stampata = apriFinestraStampa();
    await stampata.stampa("<p>x</p>", "FIR 2");
    stampata.chiudi();
    expect(close).toHaveBeenCalledOnce();
  });
});
