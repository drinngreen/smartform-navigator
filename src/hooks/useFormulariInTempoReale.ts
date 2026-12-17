import { useEffect, useRef } from "react";
import { supabase } from "@/lib/supabaseClient";

/**
 * Tiene un elenco di formulari uguale su tutti i PC collegati: richiama
 * `onChange` poco dopo ogni salvataggio fatto da chiunque e comunque una volta
 * al minuto (copre un collegamento in tempo reale caduto). Solo rilettura.
 */
export function useFormulariInTempoReale(onChange: () => void, attivo = true) {
  const ref = useRef(onChange);
  ref.current = onChange;

  useEffect(() => {
    if (!attivo) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`formulari-live-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "fir_forms" }, () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => ref.current(), 1500);
      })
      .subscribe();
    const ogniMinuto = setInterval(() => ref.current(), 60_000);
    return () => {
      if (timer) clearTimeout(timer);
      clearInterval(ogniMinuto);
      void supabase.removeChannel(channel);
    };
  }, [attivo]);
}
