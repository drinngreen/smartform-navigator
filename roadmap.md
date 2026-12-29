- [x] Audit strutturale stati FIR app: eliminare falsi positivi 202/QR/log
- [x] Audit strutturale cernite e numerazioni: garantire atomicità e idempotenza
- [x] Aggiungere guardie e test di invarianti senza modificare dati storici
- [x] Verifica completa con snapshot prima/dopo e smoke
- [x] Correggere il flusso di partenza FIR digitale: trasporto, stato/azioni, hash, firma valida, acquisizione e verifica finale (nessun invio reale senza autorizzazione)
- [x] Disattivare l'automatismo Dragon che riscrive le giacenze e nascondere temporaneamente tutte le viste Dragon
- [x] Ripristinare la vista Giacenze dalla fotografia certificata del 18/09 mattina più sole operazioni reali successive
- [x] Allineare la vista Giacenze esattamente ai PDF allegati del 18/09 e 19/09, con le due cernite già incluse e senza doppio conteggio
## Ripristino vista cernite e blocco automatismi
- [x] Individuare e ripristinare integralmente la precedente vista cernite di Magazzino Dev
- [x] Inventariare e disattivare ogni scrittura automatica collegata a Magazzino Dev/cernite
- [x] Consentire modifiche soltanto dopo un’azione umana esplicita
- [x] Verificare vista, regressioni e assenza di scritture automatiche

## Verifica registro privati allegato
- [ ] Identificare la causa tecnica della perdita delle 10 righe: cancellazioni UI, funzioni, trigger, automazioni, permessi e cronologia, senza scritture
- [ ] Stabilire se il rischio è ancora attivo e quali altri dati potrebbero essere coinvolti, con prove verificabili
- [ ] Verificare che visualizzazione, PDF ed Excel leggano l'intero registro corretto senza filtri o limiti nascosti
- [ ] Correggere solo la lettura/esportazione e validare contro le 359 righe dell'allegato; nessuna modifica ai dati senza autorizzazione

## Giacenze documentali definitive
- [x] Rendere consultabili, stampabili ed esportabili le giacenze giorno per giorno dal 18/07/2026
- [x] Usare il 18/09/2026 come fotografia di riferimento definitiva, non il 19/09 o il 21/09
- [x] Garantire che il 21/09/2026 sia la situazione finale, identica in ogni voce alla situazione attuale
- [x] Escludere scritture e automatismi; verificare PDF, Excel, stampa e controllo completo

## Invii RENTRI agosto 2026
- [x] Sostituire le sole righe di agosto con il listato finale verificato; lasciare invariati febbraio e marzo
- [x] Verificare conteggi, corrispondenza riga per riga e controlli del programma senza scritture operative
- [ ] Verificare visivamente gli export dall'anteprima — bloccato finché l'utente non accede nell'anteprima

## Richiesta 06/10/2026
- [x] Richiesta 06:34: report e CSV solo simulati, 46 FIR unici dell’allegato (42 simulati, 4 esclusi), 1.200 saldi CER/giorno verificati al grammo; nessuna scrittura. Totale teorico 255.501,17 kg, negativi 160216 e 170411 esplicitati
- [x] Vista unificata FIR e indagine documentata in docs/VERIFICA_RENTRI_PRIVATI_2026-10-06.md; nessun invio o modifica dati
- [ ] Completezza elenco oltre 100 FIR: serve verifica della paginazione ufficiale RENTRI
- [ ] Verifica live senza traccia: proxy GET attuale registra audit; serve approvazione del canale diagnostico o delle sole tracce tecniche
- [ ] Identificazione autore/causa dieci righe: richiede backup/audit originale, ricostruzioni precedenti contraddittorie
- [x] FIR registrati sul RENTRI non tornano più bozza (stato "inviato, firma partenza da app RENTRI")
- [x] Magazzino dev NON ripristinato (vietato dall’utente: deve restare non operativo)
- [x] Verifica collegamento fase per fase su evidenze conservate (sola lettura); verifica live separatamente bloccata
- [x] Confronto 46 FIR del PDF con RENTRI: tutti presenti sul RENTRI
- [ ] Registrazioni xFIR sospese su ordine 06:34: solo simulazione documentale, nessuna scrittura
- [ ] Flusso app/ufficio: invio fino "alla porta", firma da app RENTRI, rilettura stato
- [ ] Test precisi fatture Sibill — serve autorizzazione per test su dati reali
- [x] Pulsanti giacenze da FIR RENTRI (singolo + tutti), blocco database su date fino al 21/09
- [x] Vista RENTRI più chiara con ruoli inclusa intermediazione, dettaglio ed export; completezza oltre 100 non certificata
- [ ] Invio registri RENTRI con un click — bloccato: serve la configurazione degli invii dall'utente

## DARK LEMON operativo e prove totali (06/10)
- [x] Guida ufficio aggiornata con le novità
- [x] Privati dopo il 21/09 nelle giacenze (calcolo in sola lettura)
- [x] DARK LEMON: fattura da formulario, operazioni/annulli magazzino, saldi, conferimenti privati, anagrafica (anteprima + CONFERMO)
- [ ] Sibill: elenco completo di tutte le fatture e prova bozza creata/eliminata
- [ ] Stress test app dipendenti, privati, export con schermate prima/dopo (serve accesso con un account dell'app)

## Richiesta 22/10/2026
- [x] Correggere apertura nuovo cartaceo: formato e stato bozza inizializzati insieme, senza ereditare un formulario precedente; prove senza scritture reali.
## Conferma dal formulario 23/10/2026
- [x] Preparare il cantiere nel luogo di produzione strutturato RENTRI dai due moduli e conservarne indirizzo/comune/provincia/CAP; 165 test superati senza invii reali
- [ ] Verificare accettazione del campo sul servizio RENTRI: nessun invio reale autorizzato; schema ufficiale non scaricabile nel controllo attuale
- [x] Aggiungere il pulsante Carico di lavorazione nell’area Impianto usando il modulo esistente senza formulario; 161 test e 5/5 rotte superati, nessun movimento reale di prova
- [x] Mostrare la conferma registro/giacenze nei formulari aperti, con controllo RENTRI e anteprima senza scritture
- [x] Verificare pulsante e blocchi senza registrare dati di prova: 5 nuovi test, 161 test totali superati
- [ ] Verifica visiva nel formulario autenticato: accesso non disponibile, mint --self senza account corrispondente

- [x] Tolte le diciture interne (giacenze / cantiere diverso) dagli elenchi formulari
- [x] «Modifica anagrafica» dentro i formulari (la sezione anagrafiche aveva già la modifica)
- [x] FIR cartacei: nuovo cartaceo compilabile da Impianto, Niyol e Console RENTRI, senza scadenza
- [x] Cernite dal 22/09: disponibilità letta dalle giacenze ufficiali (prima le bloccavano le vecchie tabelle); carichi su CER negativi ammessi
- [x] Prova a schermo con accesso reale — fatta sul nuovo pulsante; l'accesso autenticato ora è disponibile anche per le altre prove

## Blocco conferimenti privati 26/10/2026
- [x] Corretto il controllo sulle vecchie giacenze senza riallineamenti; 4 prove PostgreSQL isolate con rollback (carico/ricevuta, cascata, data, limite 1500 kg), 182 regressioni superate; nessun conferimento reale inserito. Accesso privati autenticato verificato; salvataggio reale non eseguito per non lasciare dati.

## Carico di lavorazione accanto a Impianto
- [x] Riattivato il centro di comando Niyol e il collegamento iniziale; verificati accesso autenticato, formulari, registro e personale senza scritture; 175 test e 5/5 rotte OK
- [x] Riprodotto il modulo aperto Prometeo del 23/10: campi, note separate, quantità supplementari, conferma annullata con accesso reale; 174 test e 5/5 rotte OK, zero scritture di prova
- [x] «Carico di lavorazione» portato a scheda autonoma subito dopo Impianto nella barra principale
- [x] Rimossa la doppia entrata dentro Impianto (il modulo_operations resta nella sua scheda)
- [x] Test di posizione e prova a schermo con accesso reale

## Annullamento ricevute 29/10/2026
- [x] Annullate 00363/2026 e 00364/2026 con conferimenti collegati; originali e numeri conservati. Verifica UI: solo −80 kg RA e −154 kg MIX oggi, 21/09 identico; 201 test e 5/5 rotte OK.

## Compilazione formulari 24/11/2026
- [x] Corretta perdita/alterazione di date, quantità e altri campi, senza scritture operative o invii RENTRI
- [x] Regressioni e verifica interfaccia autenticata completate; salvataggio/rilettura provato sui mapper, nessun dato reale creato
- [x] Allarme giacenze negative con pulsante RISOLVI: motivo per CER e formulari di carico accettati sul RENTRI da confermare a mano (28/11/2026)

## Anagrafiche e formulari 11/12/2026
- [x] Collegare stabilmente contatto e azienda anche quando cambiano denominazione, CF o P.IVA, senza duplicati
- [x] Propagare il salvataggio alle tendine e al formulario aperto, senza riscrivere FIR inviati o storici
- [x] Provare modifica e rilettura con un contatto temporaneo, poi eliminare ogni traccia della prova; 268 test e 5/5 rotte superati
- [x] Rendere «Modifica» visibile accanto a ogni nominativo della rubrica e verificare l’apertura della scheda senza salvare dati

## Conferma automatica FIR chiusi 14/12/2026
- [x] Registrazione automatica FIR chiusi/firmati Multy, atomica e senza doppioni; 21/09 e cantieri esterni protetti
- [x] Controllo orario autenticato attivo; 612 FIR riletti, 537 verificati nel registro (349 movimenti nuovi), 16 esclusi, 59 bloccati senza forzature
- [x] Riepilogo automatico visibile senza elenco rosso dei FIR; hash righe protette e base invariati, delta giacenze +71.087 kg; 296 regressioni e 5/5 rotte passate

- [ ] Completare 60 FIR non registrabili: 58 scarichi peggiorerebbero saldi negativi, 1 ha date/CER contraddittori, 1 kg accettati non validi. Elenco Excel/PDF consegnato il 15/12; attende indicazioni dell'utente, dati RENTRI corretti o carichi reali; nessuna rettifica artificiale consentita.

## Preset punto 6 FIR 15/12/2026
- [x] Nuovi formulari con Solido e Alla rinfusa, entrambi modificabili a tendina anche nel modulo alternativo; scelte salvate e storici invariati
- [x] Prova a schermo sull'app autisti senza salvataggi; 301 test e 5/5 rotte superati

## Stesso elenco formulari su tutti i PC (17/12/2026)
- [x] Tutti gli elenchi formulari d'ufficio (Vista veloce, Impianto, Gestione FIR, Bozze, Cartacei, Coda reinvio, Centro App, Logistica) aggiornati subito e ogni minuto; stato RENTRI riletto ogni 5 minuti
- [ ] Decisione utente: dicitura «Registrato sul RENTRI – partenza da firmare» al posto di «Bozza» per i formulari già registrati
- [x] Stato mostrato: formulario registrato sul RENTRI mai «Bozza» (da firmare / in viaggio / accettato letti dal RENTRI, anche unità locale)
- [x] Errore invio «Conducente: scrivi nome e cognome» anche con dati compilati (segnalato 17/12 dalla scheda Bozze della Console RENTRI)
- [x] La Rocca (FRVKM 001672 NZ): non era partito per l'errore conducente; resta bozza da reinviare dall'utente (nessun invio fatto dall'assistente)

## Troppe letture RENTRI dalla Vista veloce (17/12/2026)
- [x] Lettura storica RENTRI al massimo ogni 6 ore per PC (o con «Rileggi»), ultimi 7 giorni ogni 15 minuti: il 17/12 fra le 11 e le 12 le letture erano 1.593/ora con 31 rifiuti «troppe richieste»
- [x] Stessa regola nelle altre schermate: stato Registri RENTRI valido 30 minuti senza rilettura al ritorno sulla finestra, «FIR in arrivo» dell'Impianto ogni 2 minuti

## Sospensione tentativi RENTRI Multy (17/12/2026)
- [x] Fermato ogni inoltro Multy senza ripartenza dopo 15 minuti; Niyol e dati operativi invariati. Servizio distribuito, 21 prove isolate superate e due richieste al servizio attivo fermate prima del RENTRI (sent_to_bridge=false).

## Stampa cartacei e indicatore bridge 18/12/2026
- [x] Stampare i cartacei senza QR se RENTRI non lo restituisce, con QR quando disponibile; test senza dati reali.
- [x] Distinguere pallino rete bridge dalla sospensione Multy, senza riaprire i tentativi RENTRI.
- [x] Verifica generale e controllo browser senza scritture operative: 332 test e 5/5 rotte OK.
- [x] Rendere la tendina delle bozze visibile anche nella scelta cartaceo della scheda Nuovo aperta dall'utente; verifica autenticata completata.
- [x] Correggere il timeout dello storico nella tendina cartacei usando il numero indicizzato, mantenendo l'esclusione dei numeri già utilizzati.

## Stabilizzazione RENTRI 18/12/2026
- [x] Controllo centrale nel database per ogni tentativo verso il RENTRI (migrazione 0023, funzioni distribuite); Multy resta sospesa
- [ ] Verificare con un utente che ha fatto l'accesso che la console non risponda «Accesso richiesto» (in questa sessione non c'era un accesso di prova)
- [ ] Ripristino Multy: solo dopo la conferma dal RENTRI, con la procedura in docs/RENTRI_GATE.md
- [ ] Pulsante «ho verificato sul RENTRI, sblocca» per gli invii dall'esito incerto (oggi solo procedura amministrativa)
- [x] 28/12: stampa dei formulari cartacei: finestra aperta subito al clic, stampa solo a pagine caricate, stampa dalla pagina se i popup sono bloccati (tendina bozze e Gestione FIR provate; «Salva e stampa» non provato dal vivo; in attesa della risposta dell'utente su cosa vede)

## QR cartacei e certificato VPS 29/12/2026
- [x] Identificato il problema segnalato: il formulario viene stampato, manca il QR ufficiale.
- [x] Verificato in sola lettura lo stato centrale: Multy ancora sospesa per il 423 del 21/12; il recupero QR passa da questo controllo.
- [x] Singola lettura ufficiale autorizzata dal titolare il 29/12 alle 09:23 UTC: ZRZXR 000776 CV, risposta RENTRI 200 con qr_code_bytes; Multy riattivata dal gate a 5 secondi, automatiche ancora ferme, nessun invio di formulari. Stampa in ufficio non esercitata durante questa verifica.

## Cartacei veloci 29/12/2026
- [x] Sezione «Cartacei veloci» nel riquadro dei cartacei (Impianto Multy, scheda Niyol, Console RENTRI, Vista veloce): vidima un numero sul momento, apre il formulario con QR ufficiale, stampa; elenco dei numeri già vidimati liberi. Provata solo con RENTRI finto: nessuna vidimazione reale eseguita in prova.

## Cantiere e tipo autorizzazione in anagrafica 29/12/2026
- [x] Nuovo soggetto: cantiere separato dalla sede, tipo ufficiale e data autorizzazione salvati e riportati nel formulario; modifica anagrafica con aggiunta cantiere e scelta tipo ufficiale.
- [x] Verifica completa: 395 test, 62 file, 5/5 rotte; prove browser su nuovo soggetto Multy/Niyol e modifica anagrafica con risposte simulate, nessuna scrittura reale né richiesta RENTRI.
