# Bent Bridge — DragonRifiuti ↔ Bent Cloud

Bent Cloud (bent.chat, spazio «Multyproget Cloud») legge DragonRifiuti in tempo reale tramite la funzione di database
`public.bent_bridge(chiave, azione, parametri, operatore)` (SECURITY DEFINER, chiamata via PostgREST RPC con la chiave anon).

- **Chiave**: Bent invia la sua chiave; qui è salvata solo l'impronta SHA-256 in `bent_bridge_keys`, che decide il tenant
  (Multyproget `77ec9a3d-…`). Disattivare una chiave: `update bent_bridge_keys set active=false`.
- **Registro chiamate**: `bent_bridge_log` (azione, operatore = postazione Bent, durata).
- **Sola lettura** — azioni `panoramica` (con grafici), `formulari`, `formulario`, `registro`, `giacenze` (con totali), `cernite`,
  `fatture` (cache Sibill di Multyproget), `anagrafiche`, `azienda`, `conferimenti`, `cerca`. Nessuna scrittura su registro, giacenze o RENTRI.
- **Aziende**: la chiave copre Multyproget e Niyol (`bent_bridge_keys.tenants`); il parametro `azienda` = `multy`, `niyol` o `tutte`.
  Le anagrafiche aziende sono quelle condivise; le giacenze sono solo dell'impianto Multyproget.
- **Giacenze**: stessa regola di `GiacenzeDocumentaliModule` — saldi ufficiali al 21/09/2026 (`bent_bridge_giacenze_base`,
  copia delle righe del 21/09 di `giacenzeGiornaliere18Luglio.json`) + righe `registro_generale` MULTY_IMPIANTO effettive con
  `incide_giacenze` + cernite CONFERMATA + conferimenti dei privati attivi, tutti dopo il 21/09.
- Le tabelle e la funzione sono state create direttamente sul database (non sono nelle migrazioni del progetto).
