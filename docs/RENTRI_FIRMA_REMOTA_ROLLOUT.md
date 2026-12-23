# Firma remota xFIR – preparazione e collaudo
## Perimetro
Riutilizzo del flusso di firma di partenza già presente in `rentriXfirPartenza.ts` e del pannello già esistente. Non riguarda firma del destinatario, registri, giacenze o certificati di interoperabilità. La firma remota RENTRI è intestata all'operatore; l'utente fisico deve autorizzare ogni uso sul dispositivo associato. Il file CER pubblico non contiene una chiave privata, e non va usato come password o come P12 di interoperabilità.

## Cambiamenti
- Il pannello è disponibile sul FIR emesso e ancora da firmare, non soltanto sulla bozza; l'emissione già confermata non viene automaticamente ripetuta. La correzione manuale resta esplicita, subordinata alla verifica dello stato.
- Zero polling di firma e zero retry automatici nel wrapper CUSTOM anche per GET/502/503/504. Un controllo manuale dopo conferma mobile; una sola lettura dell'esito della transazione e una lettura fresca dello stato finale. Se il FIR è già partito, si ferma dopo il primo dettaglio.
- Nessun sign-hash su cache, risposta duplicata, gate non registrato, esito incerto, rifiuto, scadenza, stato indefinito. Ogni azione deve continuare a passare dal gate, senza sbloccarlo dal codice.
- Credenziali lette da RENTRI (`only_valid=true`): nessun certificato o ID di dispositivo incorporato; selezione esplicita se ne esiste più di uno. La rotazione richiede la nuova credenziale attiva sul RENTRI, non il rilascio del frontend.
- Segreti di firma solo in memoria; nuovi log delle sessioni e del proxy non salvano SAD, token, handle o payload di firma. Il bridge effettivamente installato va verificato separatamente. Non sono cancellati log preesistenti.
- Fermata prudenziale se i dati di trasporto non risultano già accettati sul RENTRI. Nessun dato di trasporto inventato; l'operatore usa il percorso di correzione esistente dopo verifica.

## Verifiche prima di merge/deploy
1. Eseguire build/typecheck e suite di regressione completa del repository; collaudare la schermata Multy con un FIR di prova, da bozza a emesso e poi con firma mancante. Verificare anche la riapertura di un FIR già emesso, i QR, gli arrivi, il cartaceo e gli altri tenant. Nessuna modifica alle scritture contabili.
2. La produzione usa un bridge VPS separato. Verificare il suo sorgente/configurazione: consentire esclusivamente le rotte ufficiali necessarie di firma remota (non un wildcard o la disabilitazione del gate); verificare autenticazione, isolamento del tenant, redazione log, limitazione delle destinazioni e le risposte reali. Confermare che solo gli utenti autorizzati di Multy possano invocare le credenziali Multy. Non modificare la VPS senza approvazione di rollout.
3. Verificata la documentazione interattiva CA DEMO v1.0.20261221-1158: `GET /credentials/authorize-check/{handle}` restituisce 200 con SAD/handle/expires_in dopo conferma oppure 202 in attesa; nessun campo status obbligatorio. `POST /signatures/sign-hash` è il percorso corrente, algoritmo ECDSAWithSHA256. `credentials/info` fornisce key.status, cert.status e date: la credenziale deve essere valida e abilitata. `credentials/list` fornisce credentials_ids e credentials_infos. La codifica del flusso segue questi contratti. Verificare ancora corrispondenza con PRODUZIONE, le rotte formulari (hash/acquisizione) e disponibilità del servizio per Multy. Non provare percorsi alternativi automaticamente.
4. Verificare la credenziale associata al dispositivo autorizzato nel portale RENTRI e la validità/revoca del certificato. Nessun PIN, chiave privata, token o attivazione di dispositivo nel repository.
5. Con un FIR di test e un operatore sul dispositivo abilitato, provare l'intera sequenza in demo; verificare il caso di credenziale scaduta, due dispositivi, timeout, 423/429, conferma rifiutata, 202 pendente, cancellazione e due PC sullo stesso FIR. Il gate protegge le singole richieste e il client impedisce due sessioni simultanee nella stessa scheda; prima di attivare su più PC serve anche un lock di sessione persistente per issuer/FIR, senza scadenza automatica per un esito incerto, con rilascio dopo verifica ufficiale. Nessuna sonda reale senza nuova autorizzazione.
6. Rollout controllato inizialmente a Multy, reversibile, nessun bypass di FIRMA_API_ATTIVA, nessuna modifica al certificato di interoperabilità installato. Monitorare soltanto log depurati e verificare stato ufficiale prima di qualsiasi nuovo invio.

## Test isolati
- `node --experimental-transform-types --test scripts/test-rentri-firma.mjs`: 35 scenari. Node 24, mock di Supabase e rete vietata.
- Suite `supabase/functions/rentri-vps-proxy/handler_test.ts`: 32 scenari (eseguiti localmente anche tramite adattatore Node per Deno.test e le asserzioni; nessuna richiesta reale).
- Non è stato eseguito il build completo, il test visuale o il collaudo DEMO/produzione. Questa PR deve rimanere draft fino ai controlli sopra.

## Fonti RENTRI
- FAQ "Quali FIR si possono firmare tramite l'APP RENTRI FIR Digitale": https://supporto.rentri.gov.it/aswsWeb/getOnlyFaq?idFaq=N43814&idProduct=RENTRI&userRole=rentriud
- "Sottoscrizione del FIR digitale (xFIR)": https://supporto.rentri.gov.it/aswsWeb/getOnlyFaq?idFaq=N43244&idProduct=RENTRI&userRole=rentriud
- Formazione Software House, settembre 2025, diagramma di firma remota, pagina 11: https://api.rentri.gov.it/docs/eventi/Undicesimo-Incontro-Formazione-SH-20250919-v1.0.pdf#page=11

- API CA interattiva aggiornata 21/12/2026: https://demoapi.rentri.gov.it/docs?api=ca-rentri&v=v1.0#/paths/credentials-authorize-check-handle/get
- Specifica sign-hash: https://demoapi.rentri.gov.it/docs?api=ca-rentri&v=v1.0#/paths/signatures-sign-hash/post
- Specifica credenziali: https://demoapi.rentri.gov.it/docs?api=ca-rentri&v=v1.0#/paths/credentials-info/get
- Flusso operativo mobile (par. 4): https://demoapi.rentri.gov.it/docs?page=api-flussi-operativi-mobile#4-autorizzazione-credenziali-per-il-2fa-della-firma-remota
