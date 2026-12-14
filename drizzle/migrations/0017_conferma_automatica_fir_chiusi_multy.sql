CREATE TABLE public.rentri_fir_auto_sync (
 numero_fir text PRIMARY KEY,
 stato text NOT NULL DEFAULT 'attesa' CHECK (stato IN ('attesa','registrato','escluso','errore')),
 motivo text,
 dettaglio jsonb,
 controllato_il timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.rentri_fir_auto_sync TO authenticated;
GRANT ALL ON public.rentri_fir_auto_sync TO service_role;
ALTER TABLE public.rentri_fir_auto_sync ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Multy staff reads FIR automatic checks" ON public.rentri_fir_auto_sync FOR SELECT TO authenticated
 USING (public.can_access_tenant('77ec9a3d-602e-438f-97bf-1c69abd8f691'::uuid) AND public.has_role((select auth.uid()),'admin'));
CREATE INDEX rentri_fir_auto_sync_pending_idx ON public.rentri_fir_auto_sync(stato,controllato_il,numero_fir);

-- Only the authenticated server reconciler may pass a fresh official RENTRI detail.
-- No legacy stock, adjustment, private-delivery or remote RENTRI write is performed.
CREATE OR REPLACE FUNCTION public.registra_fir_chiuso_automatico(p_dettaglio jsonb)
 RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $fn$
DECLARE
 m uuid := '77ec9a3d-602e-438f-97bf-1c69abd8f691';
 p jsonb := p_dettaglio->'dati_partenza'; a jsonb := p_dettaglio->'dati_accettazione';
 prod jsonb; dest jsonb; luogo jsonb; firma jsonb;
 n text; em date; ar date; kg numeric; cer0 text; is_dest boolean; diverso boolean := false;
 oldrow public.registro_generale%ROWTYPE; numero_righe int; esito text; motivo text; direzione text;
 prima numeric; dopo numeric; giorno date;
BEGIN
 IF current_user <> 'service_role' THEN RAISE EXCEPTION 'Operazione riservata al servizio RENTRI'; END IF;
 n := upper(regexp_replace(coalesce(p->>'numero_fir',p_dettaglio->>'numero_fir',''),'[^a-zA-Z0-9]','','g'));
 IF n='' THEN RAISE EXCEPTION 'Numero FIR assente'; END IF;
 IF NOT EXISTS(SELECT 1 FROM rentri_fir_auto_sync WHERE numero_fir=n) THEN RAISE EXCEPTION 'Formulario non acquisito dal RENTRI'; END IF;
 prod:=p->'produttore'; dest:=p->'destinatario'; firma:=a->'dati_firma';
 IF upper(coalesce(p_dettaglio->>'stato_formulario','')) NOT IN ('ACCETTATO','ACCETTATOPARZIALMENTE','PARZIALMENTEACCETTATO','CHIUSO','CONCLUSO','COMPLETATO')
    OR coalesce(firma->>'data_firma','')='' OR coalesce(firma->>'identificativo_firmatario','')<>coalesce(dest->>'codice_fiscale','') THEN
   RETURN jsonb_build_object('stato','attesa','motivo','In attesa della chiusura firmata dal destinatario sul RENTRI');
 END IF;
 is_dest := dest->>'codice_fiscale'='12347770013';
 IF NOT coalesce(is_dest,false) AND coalesce(prod->>'codice_fiscale','')<>'12347770013' THEN
  RETURN jsonb_build_object('stato','escluso','motivo','Multy non è produttore né destinatario'); END IF;
 em:=left(p->>'data_emissione',10)::date; ar:=left(a->>'data_ora_arrivo',10)::date;
 IF em IS NULL OR ar IS NULL OR em<=date '2026-09-21' OR ar<=date '2026-09-21' THEN
  RETURN jsonb_build_object('stato','escluso','motivo','Date protette: fino al 21/09/2026 compreso'); END IF;
 IF em>current_date OR ar>current_date OR ar<em THEN RAISE EXCEPTION 'Date RENTRI contraddittorie'; END IF;
 cer0:=regexp_replace(coalesce(p->'rifiuto'->>'codice_eer',''),'\D','','g');
 kg:=(a->'quantita_accettata'->>'valore')::numeric;
 IF lower(a->'quantita_accettata'->>'unita_misura') IN ('t','ton','tonnellate') THEN kg:=kg*1000;
 ELSIF lower(coalesce(a->'quantita_accettata'->>'unita_misura',''))<>'kg' THEN RAISE EXCEPTION 'Unità peso accettato non valida'; END IF;
 IF length(cer0)<>6 OR kg IS NULL OR kg<=0 THEN RAISE EXCEPTION 'CER o kg accettati non validi'; END IF;
 IF is_dest THEN
  luogo:=dest->'indirizzo';
  IF coalesce(dest->>'num_iscr_sito', 'OP2501XMQ021914-TO0001')<>'OP2501XMQ021914-TO0001'
     OR coalesce(luogo->'citta'->>'comune_id','')<>'001195' OR coalesce(luogo->>'indirizzo','') !~* 'rivarossa' THEN
   RETURN jsonb_build_object('stato','escluso','motivo','Destinazione Multy diversa dall’impianto di Piscina'); END IF;
 ELSE
  luogo:=prod->'luogo_produzione';
  IF luogo IS NULL OR luogo='null'::jsonb THEN luogo:=prod->'indirizzo'; END IF;
  IF luogo IS NULL THEN RAISE EXCEPTION 'Luogo di produzione non verificabile'; END IF;
  diverso := coalesce(luogo->'citta'->>'comune_id','')<>'001195' OR coalesce(luogo->>'indirizzo','') !~* 'rivarossa';
 END IF;
 direzione:=CASE WHEN is_dest THEN 'Carico' ELSE 'Scarico' END;
 PERFORM pg_advisory_xact_lock(hashtextextended('MULTY_RENTRI_AUTO',0));
 SELECT count(*) INTO numero_righe FROM registro_generale r WHERE r.tenant_id=m AND r.registro='MULTY_IMPIANTO'
  AND upper(regexp_replace(coalesce(r.numero_formulario,''),'[^a-zA-Z0-9]','','g'))=n;
 IF numero_righe>1 THEN RAISE EXCEPTION 'Più righe per lo stesso FIR: verifica necessaria, nessuna modifica'; END IF;
 SELECT * INTO oldrow FROM registro_generale r WHERE r.tenant_id=m AND r.registro='MULTY_IMPIANTO'
  AND upper(regexp_replace(coalesce(r.numero_formulario,''),'[^a-zA-Z0-9]','','g'))=n FOR UPDATE;
 IF oldrow.id IS NOT NULL THEN
  IF oldrow.incide_giacenze OR lower(coalesce(oldrow.annotazioni,'')) LIKE '%cantiere diverso dall''impianto%' THEN
   RETURN jsonb_build_object('stato','registrato','motivo','Già registrato: nessun doppio conteggio'); END IF;
  IF oldrow.data_movimento<=date '2026-09-21' OR oldrow.al_rentri OR oldrow.stato_movimento='annullato' THEN
   RAISE EXCEPTION 'Riga storica, inviata o annullata: verifica necessaria, nessuna modifica'; END IF;
  IF oldrow.stato_movimento='effettivo' THEN RAISE EXCEPTION 'Riga effettiva senza giacenze: esclusione preesistente da verificare'; END IF;
 END IF;
 -- The daily negative-stock rule is checked atomically against the same dated official ledger.
 IF NOT is_dest AND NOT diverso THEN
  FOR giorno,prima IN
   WITH mov AS (
    SELECT r.data_movimento d, regexp_replace(coalesce(r.cer,''),'\D','','g') cer,
     (CASE WHEN r.segno='+' OR lower(r.carico_scarico)='carico' THEN 1 ELSE -1 END)*coalesce(r.quantita,0) q
     FROM registro_generale r WHERE r.tenant_id=m AND r.registro='MULTY_IMPIANTO' AND r.incide_giacenze AND r.stato_movimento='effettivo' AND r.data_movimento>date '2026-09-21'
    UNION ALL SELECT b.execution_date::date, i.codice_cer,-b.input_quantity FROM dragon_transform_batches b JOIN dragon_items i ON i.id=b.source_item_id WHERE b.company_id=m AND b.status='CONFERMATA' AND b.execution_date::date>date '2026-09-21'
    UNION ALL SELECT b.execution_date::date,i.codice_cer,o.output_quantity FROM dragon_transform_batches b JOIN dragon_transform_batch_outputs o ON o.batch_id=b.id JOIN dragon_items i ON i.id=o.output_item_id WHERE b.company_id=m AND b.status='CONFERMATA' AND b.execution_date::date>date '2026-09-21'
    UNION ALL SELECT c.data::date,public.normalize_cer(c.cer),c.kg_pesati FROM privati_conferimenti_attivi c WHERE c.tenant_id=m AND c.data::date>date '2026-09-21'
   ), giorni AS (SELECT ar d UNION SELECT d FROM mov WHERE d>=ar AND cer=cer0)
   SELECT g.d, coalesce((SELECT sum(saldo) FROM bent_bridge_giacenze_base WHERE cer=cer0),0)+coalesce((SELECT sum(q) FROM mov WHERE cer=cer0 AND d<=g.d),0) FROM giorni g ORDER BY g.d
  LOOP
   dopo:=prima-kg;
   IF dopo< -0.0005 AND dopo<prima-0.0005 THEN RAISE EXCEPTION 'CER % negativo il %: % kg. Mancano carichi reali; nessuna rettifica automatica.',cer0,giorno,dopo; END IF;
  END LOOP;
 END IF;
 motivo:=CASE WHEN diverso THEN 'Da RENTRI: chiusura firmata | cantiere diverso dall''impianto - NON incide sulle giacenze' ELSE 'Da RENTRI: chiusura firmata - conferma automatica autorizzata il 14/12/2026' END;
 IF oldrow.id IS NOT NULL THEN
  UPDATE registro_generale SET data_movimento=ar,data_emissione_formulario=em,cer=cer0,quantita=kg,peso_destino=kg,
   stato_movimento='effettivo',incide_giacenze=NOT diverso,carico_scarico=direzione,segno=CASE WHEN is_dest THEN '+' ELSE '-' END,
   annotazioni=coalesce(annotazioni,'')||' | '||motivo,raw=coalesce(raw,'{}')||jsonb_build_object('rentri_chiusura_automatica',p_dettaglio,'registrazione_precedente',to_jsonb(oldrow)) WHERE id=oldrow.id;
 ELSE
  INSERT INTO registro_generale(tenant_id,registro,numero_formulario,data_movimento,data_emissione_formulario,cer,quantita,peso_destino,carico_scarico,segno,tipo_operazione,stato_movimento,incide_giacenze,created_by_agent,annotazioni,luogo_produzione,destinazione,raw)
  VALUES(m,'MULTY_IMPIANTO',p->>'numero_fir',ar,em,cer0,kg,kg,direzione,CASE WHEN is_dest THEN '+' ELSE '-' END,direzione||' da formulario FIR','effettivo',NOT diverso,false,motivo,prod->>'denominazione',dest->>'denominazione',jsonb_build_object('rentri_chiusura_automatica',p_dettaglio));
 END IF;
 RETURN jsonb_build_object('stato','registrato','motivo',motivo,'kg',kg,'segno',direzione,'incide_giacenze',NOT diverso,'data',ar);
END $fn$;
REVOKE ALL ON FUNCTION public.registra_fir_chiuso_automatico(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.registra_fir_chiuso_automatico(jsonb) TO service_role;
