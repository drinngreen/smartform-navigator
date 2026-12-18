-- RENTRI gate: single server-side admission control for every physical attempt
-- towards the RENTRI bridge. Applied as a versioned migration byte-for-byte and
-- executed as-is by the isolated tests. Only service_role may touch it.
-- Re-running this file never changes the state of an existing issuer.

CREATE TABLE IF NOT EXISTS public.rentri_gate_issuer (
  issuer text PRIMARY KEY,
  nome text NOT NULL,
  stato text NOT NULL DEFAULT 'attivo' CHECK (stato IN ('attivo', 'sospeso')),
  origine_blocco text,
  motivo text,
  sospeso_il timestamptz,
  aggiornato_da text,
  pausa_fino_a timestamptz,
  automatiche_ferme boolean NOT NULL DEFAULT false,
  intervallo_ms integer NOT NULL DEFAULT 2000,
  max_in_volo integer NOT NULL DEFAULT 3 CHECK (max_in_volo BETWEEN 1 AND 5),
  prossima_partenza timestamptz NOT NULL DEFAULT now(),
  ultima_scrittura_il timestamptz,
  sonda_path text,
  sonda_scade_il timestamptz,
  sonda_autorizzata_da text,
  aggiornato_il timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rentri_gate_issuer_intervallo CHECK (
    (issuer = '*' AND intervallo_ms >= 500) OR intervallo_ms >= 2000
  )
);

CREATE TABLE IF NOT EXISTS public.rentri_gate_lease (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text NOT NULL REFERENCES public.rentri_gate_issuer(issuer),
  metodo text NOT NULL,
  chiave text NOT NULL,
  priorita integer NOT NULL DEFAULT 1,
  sonda boolean NOT NULL DEFAULT false,
  creato_il timestamptz NOT NULL DEFAULT now(),
  parte_il timestamptz NOT NULL,
  scade_il timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rentri_gate_lease_issuer_idx ON public.rentri_gate_lease (issuer, scade_il);
CREATE INDEX IF NOT EXISTS rentri_gate_lease_chiave_idx ON public.rentri_gate_lease (chiave);

CREATE TABLE IF NOT EXISTS public.rentri_gate_cache (
  chiave text PRIMARY KEY,
  issuer text NOT NULL REFERENCES public.rentri_gate_issuer(issuer),
  http_status integer NOT NULL,
  risposta jsonb,
  letto_il timestamptz NOT NULL DEFAULT now(),
  scade_il timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rentri_gate_cache_issuer_idx ON public.rentri_gate_cache (issuer);
CREATE INDEX IF NOT EXISTS rentri_gate_cache_scade_idx ON public.rentri_gate_cache (scade_il);

CREATE TABLE IF NOT EXISTS public.rentri_gate_operazioni (
  fingerprint text PRIMARY KEY,
  issuer text NOT NULL REFERENCES public.rentri_gate_issuer(issuer),
  semantica text,
  tipo text,
  path text,
  stato text NOT NULL CHECK (stato IN ('in_corso', 'riuscita', 'incerta')),
  http_status integer,
  risposta jsonb,
  lease_scade_il timestamptz,
  creato_il timestamptz NOT NULL DEFAULT now(),
  aggiornato_il timestamptz NOT NULL DEFAULT now(),
  scade_il timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rentri_gate_operazioni_semantica_idx ON public.rentri_gate_operazioni (semantica);
CREATE INDEX IF NOT EXISTS rentri_gate_operazioni_scade_idx ON public.rentri_gate_operazioni (scade_il);

CREATE TABLE IF NOT EXISTS public.rentri_gate_eventi (
  id bigserial PRIMARY KEY,
  issuer text NOT NULL,
  evento text NOT NULL,
  dettaglio jsonb,
  creato_il timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rentri_gate_eventi_issuer_idx ON public.rentri_gate_eventi (issuer, creato_il DESC);

ALTER TABLE public.rentri_gate_issuer ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rentri_gate_lease ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rentri_gate_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rentri_gate_operazioni ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rentri_gate_eventi ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.rentri_gate_issuer, public.rentri_gate_lease, public.rentri_gate_cache,
  public.rentri_gate_operazioni, public.rentri_gate_eventi FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.rentri_gate_eventi_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rentri_gate_issuer, public.rentri_gate_lease, public.rentri_gate_cache,
  public.rentri_gate_operazioni, public.rentri_gate_eventi TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.rentri_gate_eventi_id_seq TO service_role;

-- Initial state. Multy starts suspended (stop of 17/12/2026, RENTRI 423 sys.issuerIsBanned).
INSERT INTO public.rentri_gate_issuer (issuer, nome, stato, origine_blocco, motivo, sospeso_il, aggiornato_da, automatiche_ferme, intervallo_ms)
VALUES
  ('*', 'GLOBALE', 'attivo', NULL, NULL, NULL, 'migrazione', false, 1000),
  ('12347770013', 'Multyproget', 'sospeso', 'rentri_423',
   'Stop del 17/12/2026: RENTRI 423 sys.issuerIsBanned. Ripresa solo con procedura autorizzata dopo conferma di ripristino dal RENTRI.',
   '2026-12-17 15:29:00+00', 'migrazione', true, 2000),
  ('09879800010', 'Niyol', 'attivo', NULL, NULL, NULL, 'migrazione', false, 2000),
  ('08934760961', 'Global Reco', 'attivo', NULL, NULL, NULL, 'migrazione', false, 2000)
ON CONFLICT (issuer) DO NOTHING;

-- Admission: one atomic decision per physical attempt.
CREATE OR REPLACE FUNCTION public.rentri_gate_entra(
  p_issuer text,
  p_metodo text,
  p_chiave text,
  p_path text,
  p_semantica text DEFAULT NULL,
  p_tipo text DEFAULT NULL,
  p_priorita integer DEFAULT 1,
  p_lease_ms integer DEFAULT 65000,
  p_attesa_max_ms integer DEFAULT 8000,
  p_fresco boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  g public.rentri_gate_issuer%ROWTYPE;
  r public.rentri_gate_issuer%ROWTYPE;
  c public.rentri_gate_cache%ROWTYPE;
  o public.rentri_gate_operazioni%ROWTYPE;
  v_sonda boolean := false;
  v_attivi integer;
  v_limite integer;
  v_slot timestamptz;
  v_attesa integer;
  v_lease uuid;
  v_metodo text := upper(coalesce(p_metodo, ''));
BEGIN
  IF v_metodo NOT IN ('GET', 'POST') OR coalesce(p_chiave, '') = '' OR coalesce(p_path, '') = '' THEN
    RETURN jsonb_build_object('esito', 'richiesta_non_valida');
  END IF;
  -- Fixed lock order (global, then issuer) so concurrent workers never deadlock.
  SELECT * INTO g FROM public.rentri_gate_issuer WHERE issuer = '*' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('esito', 'sconosciuto'); END IF;
  SELECT * INTO r FROM public.rentri_gate_issuer WHERE issuer = p_issuer AND issuer <> '*' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('esito', 'sconosciuto'); END IF;
  v_now := clock_timestamp();

  DELETE FROM public.rentri_gate_lease WHERE scade_il < v_now;

  IF r.stato <> 'attivo' THEN
    IF v_metodo = 'GET' AND r.sonda_path IS NOT NULL AND r.sonda_path = p_path
       AND r.sonda_scade_il > v_now AND (r.pausa_fino_a IS NULL OR r.pausa_fino_a <= v_now) THEN
      v_sonda := true;
    ELSE
      RETURN jsonb_build_object('esito', 'sospeso', 'origine', coalesce(r.origine_blocco, 'manuale'),
        'motivo', r.motivo, 'sospeso_il', r.sospeso_il);
    END IF;
  END IF;

  IF r.pausa_fino_a IS NOT NULL AND r.pausa_fino_a > v_now THEN
    RETURN jsonb_build_object('esito', 'pausa',
      'riprova_tra_ms', ceil(extract(epoch FROM (r.pausa_fino_a - v_now)) * 1000)::bigint,
      'pausa_fino_a', r.pausa_fino_a);
  END IF;

  IF p_priorita <= 0 AND r.automatiche_ferme AND NOT v_sonda THEN
    RETURN jsonb_build_object('esito', 'automatiche_ferme');
  END IF;

  IF v_metodo = 'GET' AND NOT v_sonda THEN
    IF NOT p_fresco THEN
      SELECT * INTO c FROM public.rentri_gate_cache WHERE chiave = p_chiave AND issuer = p_issuer AND scade_il > v_now;
      IF FOUND THEN
        RETURN jsonb_build_object('esito', 'cache', 'http_status', c.http_status, 'risposta', c.risposta, 'letto_il', c.letto_il);
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.rentri_gate_lease WHERE chiave = p_chiave AND issuer = p_issuer AND metodo = 'GET') THEN
      RETURN jsonb_build_object('esito', 'in_corso', 'riprova_tra_ms', 700);
    END IF;
  END IF;

  IF v_metodo = 'POST' THEN
    FOR o IN
      SELECT * FROM public.rentri_gate_operazioni
      WHERE issuer = p_issuer AND (fingerprint = p_chiave OR (p_semantica IS NOT NULL AND semantica = p_semantica))
      ORDER BY (stato = 'in_corso') DESC, (stato = 'incerta') DESC, aggiornato_il DESC
    LOOP
      IF o.stato = 'in_corso' AND o.lease_scade_il > v_now THEN
        RETURN jsonb_build_object('esito', 'duplicato_in_corso', 'fingerprint', o.fingerprint, 'dal', o.aggiornato_il);
      ELSIF o.stato = 'in_corso' OR (o.stato = 'incerta' AND o.scade_il > v_now) THEN
        -- A worker that died mid-flight leaves an unknown outcome: same treatment as a timeout.
        RETURN jsonb_build_object('esito', 'da_verificare', 'fingerprint', o.fingerprint,
          'http_status', o.http_status, 'dal', o.aggiornato_il, 'stesso_payload', o.fingerprint = p_chiave);
      ELSIF o.stato = 'riuscita' AND o.fingerprint = p_chiave AND o.scade_il > v_now THEN
        RETURN jsonb_build_object('esito', 'duplicato_riuscito', 'fingerprint', o.fingerprint,
          'http_status', o.http_status, 'risposta', o.risposta, 'completata_il', o.aggiornato_il);
      END IF;
    END LOOP;
  END IF;

  SELECT count(*) INTO v_attivi FROM public.rentri_gate_lease WHERE issuer = p_issuer;
  v_limite := CASE WHEN p_priorita <= 0 THEN greatest(1, r.max_in_volo - 1)
                   WHEN p_priorita = 1 THEN r.max_in_volo
                   ELSE r.max_in_volo + 1 END;
  IF v_sonda THEN v_limite := 1; END IF;
  IF v_attivi >= v_limite THEN
    RETURN jsonb_build_object('esito', 'occupato', 'riprova_tra_ms', r.intervallo_ms, 'in_volo', v_attivi);
  END IF;

  v_slot := greatest(v_now, r.prossima_partenza, g.prossima_partenza);
  v_attesa := ceil(extract(epoch FROM (v_slot - v_now)) * 1000)::integer;
  IF v_attesa > greatest(0, p_attesa_max_ms) THEN
    RETURN jsonb_build_object('esito', 'occupato', 'riprova_tra_ms', v_attesa, 'in_volo', v_attivi);
  END IF;

  UPDATE public.rentri_gate_issuer
     SET prossima_partenza = v_slot + make_interval(secs => r.intervallo_ms / 1000.0),
         sonda_path = CASE WHEN v_sonda THEN NULL ELSE sonda_path END,
         sonda_scade_il = CASE WHEN v_sonda THEN NULL ELSE sonda_scade_il END,
         aggiornato_il = v_now
   WHERE issuer = p_issuer;
  UPDATE public.rentri_gate_issuer
     SET prossima_partenza = v_slot + make_interval(secs => g.intervallo_ms / 1000.0), aggiornato_il = v_now
   WHERE issuer = '*';

  INSERT INTO public.rentri_gate_lease (issuer, metodo, chiave, priorita, sonda, creato_il, parte_il, scade_il)
  VALUES (p_issuer, v_metodo, p_chiave, p_priorita, v_sonda, v_now, v_slot,
          v_slot + make_interval(secs => greatest(5000, p_lease_ms) / 1000.0))
  RETURNING id INTO v_lease;

  IF v_metodo = 'POST' THEN
    INSERT INTO public.rentri_gate_operazioni (fingerprint, issuer, semantica, tipo, path, stato, lease_scade_il, creato_il, aggiornato_il, scade_il)
    VALUES (p_chiave, p_issuer, p_semantica, p_tipo, p_path, 'in_corso',
            v_slot + make_interval(secs => greatest(5000, p_lease_ms) / 1000.0), v_now, v_now, v_now + interval '7 days')
    ON CONFLICT (fingerprint) DO UPDATE
      SET stato = 'in_corso', semantica = EXCLUDED.semantica, tipo = EXCLUDED.tipo, path = EXCLUDED.path,
          http_status = NULL, risposta = NULL, lease_scade_il = EXCLUDED.lease_scade_il,
          aggiornato_il = EXCLUDED.aggiornato_il, scade_il = EXCLUDED.scade_il;
  END IF;

  IF v_sonda THEN
    INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
    VALUES (p_issuer, 'sonda_partita', jsonb_build_object('path', p_path, 'autorizzata_da', r.sonda_autorizzata_da));
  END IF;

  RETURN jsonb_build_object('esito', 'ok', 'lease', v_lease, 'attendi_ms', v_attesa, 'sonda', v_sonda);
END;
$$;

-- Exit: releases the lease and records what the attempt proved.
-- p_esito: 'risposta' (an HTTP answer arrived), 'non_inviata' (certainly not delivered), 'incerta' (timeout/unknown).
CREATE OR REPLACE FUNCTION public.rentri_gate_esce(
  p_lease uuid,
  p_issuer text,
  p_metodo text,
  p_chiave text,
  p_esito text,
  p_http_status integer DEFAULT NULL,
  p_risposta jsonb DEFAULT NULL,
  p_ttl_ms integer DEFAULT 0,
  p_retry_after_ms integer DEFAULT NULL,
  p_motivo text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_now timestamptz;
  r public.rentri_gate_issuer%ROWTYPE;
  l public.rentri_gate_lease%ROWTYPE;
  v_metodo text := upper(coalesce(p_metodo, ''));
  v_ok boolean := p_esito = 'risposta' AND p_http_status BETWEEN 200 AND 299;
  v_pausa_ms bigint;
  v_stato text;
BEGIN
  SELECT * INTO r FROM public.rentri_gate_issuer WHERE issuer = p_issuer AND issuer <> '*' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('esito', 'sconosciuto'); END IF;
  v_now := clock_timestamp();
  DELETE FROM public.rentri_gate_lease WHERE id = p_lease AND issuer = p_issuer RETURNING * INTO l;
  v_stato := r.stato;

  IF p_esito = 'risposta' AND p_http_status = 423 THEN
    UPDATE public.rentri_gate_issuer
       SET stato = 'sospeso', origine_blocco = 'rentri_423', motivo = left(coalesce(p_motivo, 'RENTRI 423'), 500),
           sospeso_il = v_now, aggiornato_da = 'gate', automatiche_ferme = true,
           sonda_path = NULL, sonda_scade_il = NULL, aggiornato_il = v_now
     WHERE issuer = p_issuer;
    v_stato := 'sospeso';
    INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
    VALUES (p_issuer, 'sospeso_da_423', jsonb_build_object('motivo', left(coalesce(p_motivo, ''), 500), 'sonda', coalesce(l.sonda, false)));
  ELSIF p_esito = 'risposta' AND p_http_status = 429 THEN
    v_pausa_ms := least(greatest(coalesce(p_retry_after_ms, 900000), 60000), 86400000);
    UPDATE public.rentri_gate_issuer
       SET pausa_fino_a = greatest(coalesce(pausa_fino_a, v_now), v_now + make_interval(secs => v_pausa_ms / 1000.0)),
           automatiche_ferme = true, aggiornato_il = v_now
     WHERE issuer = p_issuer;
    INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
    VALUES (p_issuer, 'pausa_da_429', jsonb_build_object('pausa_ms', v_pausa_ms, 'sonda', coalesce(l.sonda, false)));
  ELSIF coalesce(l.sonda, false) THEN
    IF v_ok THEN
      -- Prudent reactivation: manual work only, slower pace, automatic backlog stays stopped.
      UPDATE public.rentri_gate_issuer
         SET stato = 'attivo', origine_blocco = NULL, motivo = NULL, sospeso_il = NULL, aggiornato_da = 'sonda',
             automatiche_ferme = true, intervallo_ms = greatest(intervallo_ms, 5000),
             prossima_partenza = v_now + interval '5 seconds', aggiornato_il = v_now
       WHERE issuer = p_issuer;
      v_stato := 'attivo';
      INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
      VALUES (p_issuer, 'riattivato_da_sonda', jsonb_build_object('http_status', p_http_status));
    ELSE
      INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
      VALUES (p_issuer, 'sonda_fallita', jsonb_build_object('esito', p_esito, 'http_status', p_http_status));
    END IF;
  END IF;

  IF v_metodo = 'GET' THEN
    IF v_ok AND p_ttl_ms > 0 AND l.id IS NOT NULL
       AND (r.ultima_scrittura_il IS NULL OR r.ultima_scrittura_il < l.creato_il)
       AND (p_risposta IS NULL OR pg_column_size(p_risposta) < 1500000) THEN
      INSERT INTO public.rentri_gate_cache (chiave, issuer, http_status, risposta, letto_il, scade_il)
      VALUES (p_chiave, p_issuer, p_http_status, p_risposta, v_now, v_now + make_interval(secs => p_ttl_ms / 1000.0))
      ON CONFLICT (chiave) DO UPDATE
        SET http_status = EXCLUDED.http_status, risposta = EXCLUDED.risposta,
            letto_il = EXCLUDED.letto_il, scade_il = EXCLUDED.scade_il, issuer = EXCLUDED.issuer;
    END IF;
  ELSIF v_metodo = 'POST' THEN
    IF v_ok THEN
      UPDATE public.rentri_gate_operazioni
         SET stato = 'riuscita', http_status = p_http_status, risposta = p_risposta, lease_scade_il = NULL,
             aggiornato_il = v_now, scade_il = v_now + make_interval(secs => greatest(p_ttl_ms, 1000) / 1000.0)
       WHERE fingerprint = p_chiave AND issuer = p_issuer;
    ELSIF p_esito = 'incerta' OR (p_esito = 'risposta' AND (p_http_status >= 500 OR p_http_status = 408)) THEN
      UPDATE public.rentri_gate_operazioni
         SET stato = 'incerta', http_status = p_http_status, risposta = p_risposta, lease_scade_il = NULL,
             aggiornato_il = v_now, scade_il = v_now + interval '7 days'
       WHERE fingerprint = p_chiave AND issuer = p_issuer;
    ELSE
      -- Definitive refusal or certainly not delivered: nothing was committed remotely.
      DELETE FROM public.rentri_gate_operazioni WHERE fingerprint = p_chiave AND issuer = p_issuer AND stato = 'in_corso';
    END IF;
    IF v_ok OR p_esito = 'incerta' OR (p_esito = 'risposta' AND p_http_status >= 500) THEN
      -- A write may have changed remote state: no cached read survives it.
      UPDATE public.rentri_gate_issuer SET ultima_scrittura_il = v_now, aggiornato_il = v_now WHERE issuer = p_issuer;
      DELETE FROM public.rentri_gate_cache WHERE issuer = p_issuer;
    END IF;
  END IF;

  -- Bounded cleanup of expired technical metadata only.
  DELETE FROM public.rentri_gate_cache WHERE chiave IN (
    SELECT chiave FROM public.rentri_gate_cache WHERE scade_il < v_now LIMIT 200);
  DELETE FROM public.rentri_gate_operazioni WHERE fingerprint IN (
    SELECT fingerprint FROM public.rentri_gate_operazioni WHERE scade_il < v_now AND stato <> 'in_corso' LIMIT 200);
  DELETE FROM public.rentri_gate_operazioni WHERE fingerprint IN (
    SELECT fingerprint FROM public.rentri_gate_operazioni WHERE stato = 'in_corso' AND creato_il < v_now - interval '7 days' LIMIT 200);
  DELETE FROM public.rentri_gate_eventi WHERE id IN (
    SELECT id FROM public.rentri_gate_eventi WHERE creato_il < v_now - interval '180 days' LIMIT 200);

  RETURN jsonb_build_object('esito', 'ok', 'stato', v_stato, 'lease_trovata', l.id IS NOT NULL);
END;
$$;

-- Administrative procedures (service_role only, never reachable from a browser or a request body).
CREATE OR REPLACE FUNCTION public.rentri_gate_sospendi(p_issuer text, p_motivo text, p_operatore text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF coalesce(trim(p_motivo), '') = '' OR coalesce(trim(p_operatore), '') = '' THEN
    RAISE EXCEPTION 'Motivo e operatore sono obbligatori';
  END IF;
  UPDATE public.rentri_gate_issuer
     SET stato = 'sospeso', origine_blocco = 'manuale', motivo = left(p_motivo, 500), sospeso_il = now(),
         aggiornato_da = left(p_operatore, 120), automatiche_ferme = true, sonda_path = NULL, sonda_scade_il = NULL, aggiornato_il = now()
   WHERE issuer = p_issuer AND issuer <> '*';
  IF NOT FOUND THEN RAISE EXCEPTION 'Issuer sconosciuto'; END IF;
  INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
  VALUES (p_issuer, 'sospeso_manualmente', jsonb_build_object('motivo', p_motivo, 'operatore', p_operatore));
  RETURN jsonb_build_object('issuer', p_issuer, 'stato', 'sospeso');
END;
$$;

CREATE OR REPLACE FUNCTION public.rentri_gate_autorizza_sonda(p_issuer text, p_path text, p_operatore text, p_minuti integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE r public.rentri_gate_issuer%ROWTYPE;
BEGIN
  IF coalesce(trim(p_operatore), '') = '' OR coalesce(p_path, '') !~ '^/' THEN
    RAISE EXCEPTION 'Operatore e percorso GET sono obbligatori';
  END IF;
  SELECT * INTO r FROM public.rentri_gate_issuer WHERE issuer = p_issuer AND issuer <> '*' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Issuer sconosciuto'; END IF;
  IF r.stato <> 'sospeso' THEN RAISE EXCEPTION 'La sonda serve solo per un issuer sospeso'; END IF;
  UPDATE public.rentri_gate_issuer
     SET sonda_path = p_path, sonda_scade_il = now() + make_interval(mins => least(greatest(p_minuti, 1), 30)),
         sonda_autorizzata_da = left(p_operatore, 120), aggiornato_il = now()
   WHERE issuer = p_issuer;
  INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
  VALUES (p_issuer, 'sonda_autorizzata', jsonb_build_object('path', p_path, 'operatore', p_operatore, 'minuti', p_minuti));
  RETURN jsonb_build_object('issuer', p_issuer, 'sonda_path', p_path);
END;
$$;

CREATE OR REPLACE FUNCTION public.rentri_gate_riattiva(p_issuer text, p_operatore text, p_conferma_rentri text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF coalesce(trim(p_operatore), '') = '' OR length(coalesce(trim(p_conferma_rentri), '')) < 10 THEN
    RAISE EXCEPTION 'Servono operatore e riferimento della conferma di ripristino ricevuta dal RENTRI';
  END IF;
  UPDATE public.rentri_gate_issuer
     SET stato = 'attivo', origine_blocco = NULL, motivo = NULL, sospeso_il = NULL, aggiornato_da = left(p_operatore, 120),
         pausa_fino_a = NULL, automatiche_ferme = true, intervallo_ms = greatest(intervallo_ms, 5000),
         prossima_partenza = now() + interval '5 seconds', sonda_path = NULL, sonda_scade_il = NULL, aggiornato_il = now()
   WHERE issuer = p_issuer AND issuer <> '*';
  IF NOT FOUND THEN RAISE EXCEPTION 'Issuer sconosciuto'; END IF;
  INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
  VALUES (p_issuer, 'riattivato_manualmente', jsonb_build_object('operatore', p_operatore, 'conferma_rentri', p_conferma_rentri));
  RETURN jsonb_build_object('issuer', p_issuer, 'stato', 'attivo', 'automatiche_ferme', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rentri_gate_riprendi_automatiche(p_issuer text, p_operatore text, p_intervallo_ms integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF coalesce(trim(p_operatore), '') = '' THEN RAISE EXCEPTION 'Operatore obbligatorio'; END IF;
  UPDATE public.rentri_gate_issuer
     SET automatiche_ferme = false, intervallo_ms = greatest(coalesce(p_intervallo_ms, intervallo_ms), 2000),
         aggiornato_da = left(p_operatore, 120), aggiornato_il = now()
   WHERE issuer = p_issuer AND issuer <> '*' AND stato = 'attivo';
  IF NOT FOUND THEN RAISE EXCEPTION 'Issuer sconosciuto o non attivo'; END IF;
  INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
  VALUES (p_issuer, 'automatiche_riprese', jsonb_build_object('operatore', p_operatore, 'intervallo_ms', p_intervallo_ms));
  RETURN jsonb_build_object('issuer', p_issuer, 'automatiche_ferme', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.rentri_gate_sblocca_operazione(p_fingerprint text, p_operatore text, p_verifica text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE o public.rentri_gate_operazioni%ROWTYPE;
BEGIN
  IF coalesce(trim(p_operatore), '') = '' OR length(coalesce(trim(p_verifica), '')) < 10 THEN
    RAISE EXCEPTION 'Servono operatore ed esito della verifica fatta sul RENTRI';
  END IF;
  DELETE FROM public.rentri_gate_operazioni
   WHERE fingerprint = p_fingerprint AND (stato = 'incerta' OR (stato = 'in_corso' AND lease_scade_il < now()))
   RETURNING * INTO o;
  IF o.fingerprint IS NULL THEN RAISE EXCEPTION 'Nessuna operazione da verificare con questa impronta'; END IF;
  INSERT INTO public.rentri_gate_eventi (issuer, evento, dettaglio)
  VALUES (o.issuer, 'operazione_sbloccata', jsonb_build_object('fingerprint', p_fingerprint, 'path', o.path,
          'operatore', p_operatore, 'verifica', p_verifica));
  RETURN jsonb_build_object('fingerprint', p_fingerprint, 'sbloccata', true);
END;
$$;

REVOKE ALL ON FUNCTION public.rentri_gate_entra(text, text, text, text, text, text, integer, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_esce(uuid, text, text, text, text, integer, jsonb, integer, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_sospendi(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_autorizza_sonda(text, text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_riattiva(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_riprendi_automatiche(text, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rentri_gate_sblocca_operazione(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rentri_gate_entra(text, text, text, text, text, text, integer, integer, integer, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_esce(uuid, text, text, text, text, integer, jsonb, integer, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_sospendi(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_autorizza_sonda(text, text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_riattiva(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_riprendi_automatiche(text, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.rentri_gate_sblocca_operazione(text, text, text) TO service_role;
