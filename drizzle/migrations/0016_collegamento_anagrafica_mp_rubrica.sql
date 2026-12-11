ALTER TABLE public.rubrica_contatti
  ADD COLUMN IF NOT EXISTS anagrafica_mp_id uuid REFERENCES public.anagrafica_aziende_mp(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS rubrica_contatti_anagrafica_mp_id_idx
  ON public.rubrica_contatti(anagrafica_mp_id);

CREATE OR REPLACE FUNCTION public.upsert_soggetto_anagrafica(
  p_tenant_id uuid,
  p_ragione_sociale text,
  p_codice_fiscale text DEFAULT NULL,
  p_partita_iva text DEFAULT NULL,
  p_indirizzo text DEFAULT NULL,
  p_comune text DEFAULT NULL,
  p_provincia text DEFAULT NULL,
  p_cap text DEFAULT NULL,
  p_telefono text DEFAULT NULL,
  p_cellulare text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_pec text DEFAULT NULL,
  p_categoria text DEFAULT 'CLIENTE',
  p_autorizzazioni text DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_contatto_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cat text := upper(coalesce(nullif(trim(p_categoria), ''), 'CLIENTE'));
  v_rs text := nullif(trim(p_ragione_sociale), '');
  v_cf text := nullif(trim(p_codice_fiscale), '');
  v_pi text := nullif(trim(p_partita_iva), '');
  v_az_id uuid;
  v_ct_id uuid;
  v_contatto public.rubrica_contatti%ROWTYPE;
  v_old_cf text;
  v_old_pi text;
  v_old_rs text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Non autenticato';
  END IF;
  IF NOT (has_role(auth.uid(), 'admin') OR is_multy_niyol_admin() OR p_tenant_id = get_user_tenant(auth.uid())) THEN
    RAISE EXCEPTION 'Non autorizzato su questo tenant';
  END IF;
  IF v_rs IS NULL THEN
    RAISE EXCEPTION 'Denominazione obbligatoria';
  END IF;

  IF p_contatto_id IS NOT NULL THEN
    SELECT * INTO v_contatto
      FROM public.rubrica_contatti
     WHERE id = p_contatto_id AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Contatto non trovato su questo tenant';
    END IF;

    v_ct_id := v_contatto.id;
    v_az_id := v_contatto.anagrafica_mp_id;
    v_old_cf := nullif(trim(v_contatto.codice_fiscale), '');
    v_old_pi := nullif(trim(v_contatto.partita_iva), '');
    v_old_rs := coalesce(nullif(trim(v_contatto.ragione_sociale), ''), nullif(trim(v_contatto.nome), ''));

    IF v_az_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.anagrafica_aziende_mp
       WHERE id = v_az_id AND tenant_id = p_tenant_id
    ) THEN
      RAISE EXCEPTION 'Collegamento anagrafica non valido su questo tenant';
    END IF;
  END IF;

  IF v_az_id IS NULL AND p_contatto_id IS NOT NULL THEN
    SELECT a.id INTO v_az_id
      FROM public.anagrafica_aziende_mp a
     WHERE a.tenant_id = p_tenant_id
       AND (
         (v_old_cf IS NOT NULL AND upper(a.codice_fiscale) = upper(v_old_cf))
         OR (v_old_pi IS NOT NULL AND upper(a.partita_iva) = upper(v_old_pi))
         OR (v_old_rs IS NOT NULL AND upper(a.ragione_sociale) = upper(v_old_rs))
       )
     ORDER BY
       CASE
         WHEN v_old_cf IS NOT NULL AND upper(a.codice_fiscale) = upper(v_old_cf) THEN 0
         WHEN v_old_pi IS NOT NULL AND upper(a.partita_iva) = upper(v_old_pi) THEN 1
         ELSE 2
       END,
       a.updated_at DESC
     LIMIT 1;
  END IF;

  IF v_az_id IS NULL THEN
    SELECT id INTO v_az_id FROM public.anagrafica_aziende_mp
     WHERE tenant_id = p_tenant_id
       AND ((v_cf IS NOT NULL AND upper(codice_fiscale) = upper(v_cf))
         OR (v_pi IS NOT NULL AND upper(partita_iva) = upper(v_pi))
         OR ((v_cf IS NULL AND v_pi IS NULL) AND upper(ragione_sociale) = upper(v_rs)))
     ORDER BY updated_at DESC LIMIT 1;
  END IF;

  IF v_az_id IS NULL THEN
    INSERT INTO public.anagrafica_aziende_mp (
      tenant_id, ragione_sociale, codice_fiscale, partita_iva, indirizzo, citta, provincia, cap,
      telefono, cellulare, email, pec, note,
      cliente, fornitore, trasportatore, destinatario, intermediario, attivo
    ) VALUES (
      p_tenant_id, v_rs, v_cf, v_pi, nullif(trim(p_indirizzo), ''), nullif(trim(p_comune), ''),
      nullif(trim(p_provincia), ''), nullif(trim(p_cap), ''), nullif(trim(p_telefono), ''),
      nullif(trim(p_cellulare), ''), nullif(trim(p_email), ''), nullif(trim(p_pec), ''), nullif(trim(p_note), ''),
      v_cat IN ('CLIENTE', 'PRODUTTORE'), v_cat = 'FORNITORE', v_cat = 'TRASPORTATORE',
      v_cat = 'DESTINATARIO', v_cat = 'INTERMEDIARIO', true
    ) RETURNING id INTO v_az_id;
  ELSE
    UPDATE public.anagrafica_aziende_mp SET
      ragione_sociale = v_rs,
      codice_fiscale = coalesce(v_cf, codice_fiscale),
      partita_iva = coalesce(v_pi, partita_iva),
      indirizzo = coalesce(nullif(trim(p_indirizzo), ''), indirizzo),
      citta = coalesce(nullif(trim(p_comune), ''), citta),
      provincia = coalesce(nullif(trim(p_provincia), ''), provincia),
      cap = coalesce(nullif(trim(p_cap), ''), cap),
      telefono = coalesce(nullif(trim(p_telefono), ''), telefono),
      cellulare = coalesce(nullif(trim(p_cellulare), ''), cellulare),
      email = coalesce(nullif(trim(p_email), ''), email),
      pec = coalesce(nullif(trim(p_pec), ''), pec),
      note = coalesce(nullif(trim(p_note), ''), note),
      cliente = cliente OR v_cat IN ('CLIENTE', 'PRODUTTORE'),
      fornitore = fornitore OR v_cat = 'FORNITORE',
      trasportatore = trasportatore OR v_cat = 'TRASPORTATORE',
      destinatario = destinatario OR v_cat = 'DESTINATARIO',
      intermediario = intermediario OR v_cat = 'INTERMEDIARIO',
      updated_at = now()
    WHERE id = v_az_id;
  END IF;

  IF p_contatto_id IS NULL THEN
    SELECT id INTO v_ct_id FROM public.rubrica_contatti
     WHERE tenant_id = p_tenant_id
       AND ((v_cf IS NOT NULL AND upper(codice_fiscale) = upper(v_cf))
         OR (v_pi IS NOT NULL AND upper(partita_iva) = upper(v_pi))
         OR ((v_cf IS NULL AND v_pi IS NULL) AND upper(coalesce(ragione_sociale, nome)) = upper(v_rs)))
     ORDER BY updated_at DESC LIMIT 1;
  END IF;

  IF v_ct_id IS NULL THEN
    INSERT INTO public.rubrica_contatti (
      tenant_id, nome, ragione_sociale, codice_fiscale, partita_iva, indirizzo, comune, provincia, cap,
      telefono, cellulare, email, pec, categoria, ruoli, autorizzazioni, note, origine, anagrafica_mp_id
    ) VALUES (
      p_tenant_id, v_rs, v_rs, v_cf, v_pi, nullif(trim(p_indirizzo), ''), nullif(trim(p_comune), ''),
      nullif(trim(p_provincia), ''), nullif(trim(p_cap), ''), nullif(trim(p_telefono), ''),
      nullif(trim(p_cellulare), ''), nullif(trim(p_email), ''), nullif(trim(p_pec), ''),
      v_cat, v_cat, nullif(trim(p_autorizzazioni), ''), nullif(trim(p_note), ''), 'manuale', v_az_id
    ) RETURNING id INTO v_ct_id;
  ELSE
    UPDATE public.rubrica_contatti SET
      nome = coalesce(nullif(nome, ''), v_rs),
      ragione_sociale = v_rs,
      codice_fiscale = coalesce(v_cf, codice_fiscale),
      partita_iva = coalesce(v_pi, partita_iva),
      indirizzo = coalesce(nullif(trim(p_indirizzo), ''), indirizzo),
      comune = coalesce(nullif(trim(p_comune), ''), comune),
      provincia = coalesce(nullif(trim(p_provincia), ''), provincia),
      cap = coalesce(nullif(trim(p_cap), ''), cap),
      telefono = coalesce(nullif(trim(p_telefono), ''), telefono),
      cellulare = coalesce(nullif(trim(p_cellulare), ''), cellulare),
      email = coalesce(nullif(trim(p_email), ''), email),
      pec = coalesce(nullif(trim(p_pec), ''), pec),
      categoria = v_cat,
      ruoli = coalesce(nullif(ruoli, ''), v_cat),
      autorizzazioni = coalesce(nullif(trim(p_autorizzazioni), ''), autorizzazioni),
      note = coalesce(nullif(trim(p_note), ''), note),
      anagrafica_mp_id = v_az_id,
      updated_at = now()
    WHERE id = v_ct_id;
  END IF;

  RETURN jsonb_build_object('azienda_id', v_az_id, 'contatto_id', v_ct_id, 'categoria', v_cat, 'ragione_sociale', v_rs);
END;
$$;

GRANT EXECUTE ON FUNCTION public.upsert_soggetto_anagrafica(uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, uuid) TO authenticated, service_role;