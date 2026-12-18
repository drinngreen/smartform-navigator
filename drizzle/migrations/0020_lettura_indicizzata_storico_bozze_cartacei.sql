CREATE OR REPLACE FUNCTION public.bozze_cartacee_numeri_presenti(p_numeri text[])
RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = public, extensions
SET enable_seqscan = off
SET enable_indexscan = off
AS $$
DECLARE n text; presenti text[] := '{}';
BEGIN
  IF cardinality(p_numeri) > 1000 THEN RAISE EXCEPTION 'Troppi numeri'; END IF;
  FOREACH n IN ARRAY p_numeri LOOP
    IF n !~ '^[A-Z]{5}[0-9]{6}[A-Z]{2}$' THEN RAISE EXCEPTION 'Numero non valido'; END IF;
    IF EXISTS (
      SELECT 1 FROM public.rentri_operazioni r
      WHERE r.http_status >= 200 AND r.http_status < 300
      AND r.rentri_path ILIKE '%' || substring(n from 1 for 5) || '%' || substring(n from 6 for 6) || '%' || substring(n from 12 for 2) || '%'
    ) THEN presenti := array_append(presenti, n); END IF;
  END LOOP;
  RETURN presenti;
END;
$$;
REVOKE ALL ON FUNCTION public.bozze_cartacee_numeri_presenti(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bozze_cartacee_numeri_presenti(text[]) TO authenticated, service_role;