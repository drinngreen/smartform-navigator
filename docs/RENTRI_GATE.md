# Controllo centrale delle richieste RENTRI (gate)

Fonte SQL: `scripts/sql/rentri-gate.sql` (migrazione `0023_rentri_gate_centrale`). Prove: `src/__tests__/regression/rentriGate.test.ts`.

## Cosa fa
Ogni tentativo fisico verso il bridge passa da `rentri-vps-proxy`, che prima chiede il via libera al database:

- **Stato per issuer** (`rentri_gate_issuer`): `attivo` / `sospeso`, pausa dopo un 429, letture automatiche ferme.
- **Ritmo**: almeno 2 secondi fra due partenze dello stesso issuer (1 secondo globale), al massimo 3 richieste in volo (2 per le letture automatiche, 4 con un invio). Valori prudenziali nostri, **non** un limite ufficiale RENTRI.
- **Attesa**: nessuna prenotazione di una partenza futura. Se non c'è uno slot immediato, l'app attende brevemente e chiede nuovamente al DB (mai al RENTRI); un 423/429 sopravvenuto ferma anche chi era già in attesa. Una risposta anomala con una lease differita viene rifiutata.
- **Letture identiche**: una sola parte, le altre ricevono la stessa risposta (`da_cache: true`, `letto_il`). Durate: stato/dettaglio 15 s, elenchi recenti 60 s, elenchi 3–14 giorni 30 min, oltre 14 giorni 3 ore, documenti di vidimazione 1–6 ore. Ogni invio riuscito o incerto svuota la cache dell'issuer. `fresco: true` salta la cache; se una lettura fresca identica è in corso viene restituito un esito locale non inviato, senza duplicarla. Una lettura follower non sostituisce un leader fallito. Nessuna ripetizione su alias alternativo dopo un 5xx.
- **Invii (POST)**: mai ripetuti in automatico. Doppio clic / due PC → un solo invio. Invio identico già riuscito → ricevuta autentica del primo (`duplicato: true`; 24 h, 10 min dopo un 202, 30 s per la richiesta di nuovi numeri). Timeout o 5xx → `OPERAZIONE_DA_VERIFICARE`: nessun reinvio finché non viene sbloccato.
- **429** → pausa per Retry-After (default 15 min, minimo 1 min, massimo 24 h) e letture automatiche ferme. **423** → issuer sospeso senza scadenza.
- Errore del gate o del database → richiesta **non inviata**.

Le risposte fermate dal gate hanno trasporto HTTP 200, `success: false`, `sent_to_bridge: false`, `origine_blocco` (`sospensione`, `rentri_429`, `gate_locale`, `operazione_duplicata`, `operazione_da_verificare`, `gate_non_disponibile`, `issuer_sconosciuto`).

## Procedure amministrative
Solo dal backend con ruolo di servizio; nessuna è raggiungibile dal browser o dal corpo di una richiesta. Ogni azione finisce in `rentri_gate_eventi`.

### Ripristino di un issuer sospeso — SOLO dopo la conferma di ripristino dal RENTRI
Via A, sonda singola:
1. `select rentri_gate_autorizza_sonda('12347770013', '/formulari/v1.0/<NUMERO>', '<operatore>', 10);` — il percorso deve essere una GET, scritto con i parametri in ordine alfabetico.
2. Entro 10 minuti eseguire **una** lettura di quel percorso esatto dal programma. È l'unica richiesta che parte.
3. Esito 2xx → issuer `attivo` in modo prudente: ritmo a 5 s, letture automatiche ferme, nessun backlog inviato. Esito 423/429/errore → resta sospeso, la sonda è consumata; non riprovare senza una nuova conferma.

Via B, senza sonda: `select rentri_gate_riattiva('12347770013', '<operatore>', '<riferimento della conferma RENTRI>');`

Poi, quando il lavoro manuale è stabile: `select rentri_gate_riprendi_automatiche('12347770013', '<operatore>', 2000);`

### Altre
- Sospendere: `select rentri_gate_sospendi('<issuer>', '<motivo>', '<operatore>');`
- Sbloccare un invio dall'esito incerto dopo averlo verificato sul RENTRI: `select rentri_gate_sblocca_operazione('<fingerprint>', '<operatore>', '<esito della verifica>');`

Issuer: Multyproget `12347770013`, Niyol `09879800010`, Global Reco `08934760961`.

## Limiti noti
- Il codice del bridge sulla VPS non è in questo repository: non è verificato se inoltra `Retry-After` né se ha retry propri.
- Gli invii incerti richiedono la verifica e lo sblocco amministrativo (nessun pulsante). La migrazione 0023 conserva i metadati degli esiti incerti per 7 giorni: fino al prossimo rafforzamento del DB, non reinviare dopo tale intervallo senza una verifica esplicita sul RENTRI.
- Dopo un esito reale, se il DB non conferma la registrazione nel gate, la ricevuta originale non viene persa e la risposta espone `gate_esito_non_registrato`. In questo caso non riprovare e verificare lo stato tecnico prima di riprendere.
