CREATE TABLE IF NOT EXISTS public.partner_auth_attempts (
  phone TEXT PRIMARY KEY CHECK (phone ~ '^[0-9]{10}$'),
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.partner_auth_attempts ENABLE ROW LEVEL SECURITY;
GRANT ALL PRIVILEGES ON public.partner_auth_attempts TO service_role;

DROP POLICY IF EXISTS "service_role_all_partner_auth_attempts"
  ON public.partner_auth_attempts;
CREATE POLICY "service_role_all_partner_auth_attempts"
  ON public.partner_auth_attempts
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

REVOKE ALL ON TABLE public.service_partners FROM anon, authenticated;
REVOKE ALL ON TABLE public.partner_job_assignments FROM anon, authenticated;
REVOKE ALL ON TABLE public.partner_auth_attempts FROM anon, authenticated;

DROP POLICY IF EXISTS "anon_select_partners" ON public.service_partners;
DROP POLICY IF EXISTS "anon_select_assignments" ON public.partner_job_assignments;
DROP POLICY IF EXISTS "anon_insert_assignments" ON public.partner_job_assignments;
DROP POLICY IF EXISTS "anon_update_assignments" ON public.partner_job_assignments;
DROP POLICY IF EXISTS "anon_all_partners" ON public.service_partners;
DROP POLICY IF EXISTS "anon_all_pja" ON public.partner_job_assignments;
DROP POLICY IF EXISTS "public_service_partners" ON public.service_partners;
DROP POLICY IF EXISTS "public_pja" ON public.partner_job_assignments;

CREATE OR REPLACE FUNCTION public.record_partner_auth_failure(p_phone TEXT)
RETURNS TABLE (failed_attempts INTEGER, locked_until TIMESTAMPTZ)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  INSERT INTO public.partner_auth_attempts AS attempts (phone, failed_attempts, locked_until)
  VALUES (p_phone, 1, NULL)
  ON CONFLICT (phone) DO UPDATE
  SET
    failed_attempts = CASE
      WHEN attempts.locked_until > now() THEN attempts.failed_attempts
      WHEN attempts.locked_until IS NOT NULL THEN 1
      ELSE attempts.failed_attempts + 1
    END,
    locked_until = CASE
      WHEN attempts.locked_until > now() THEN attempts.locked_until
      WHEN (
        CASE
          WHEN attempts.locked_until IS NOT NULL THEN 1
          ELSE attempts.failed_attempts + 1
        END
      ) >= 5 THEN now() + INTERVAL '15 minutes'
      ELSE NULL
    END,
    updated_at = now()
  RETURNING attempts.failed_attempts, attempts.locked_until;
$$;

REVOKE ALL ON FUNCTION public.record_partner_auth_failure(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_partner_auth_failure(TEXT) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_partner_auth_failure(TEXT) TO service_role;
