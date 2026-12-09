CREATE TABLE IF NOT EXISTS public.partner_sos_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id UUID NOT NULL REFERENCES public.service_partners(id) ON DELETE CASCADE,
  partner_name TEXT NOT NULL,
  partner_phone TEXT NOT NULL,
  job_id TEXT,
  latitude DOUBLE PRECISION CHECK (latitude BETWEEN -90 AND 90),
  longitude DOUBLE PRECISION CHECK (longitude BETWEEN -180 AND 180),
  maps_url TEXT,
  locality TEXT NOT NULL DEFAULT 'Nellore',
  status TEXT NOT NULL DEFAULT 'triggered',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_partner_sos_alerts_created_at
  ON public.partner_sos_alerts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_partner_sos_alerts_partner_id
  ON public.partner_sos_alerts(partner_id);

ALTER TABLE public.partner_sos_alerts ENABLE ROW LEVEL SECURITY;
GRANT ALL PRIVILEGES ON public.partner_sos_alerts TO service_role;

DROP POLICY IF EXISTS "service_role_all_partner_sos_alerts"
  ON public.partner_sos_alerts;
CREATE POLICY "service_role_all_partner_sos_alerts"
  ON public.partner_sos_alerts
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);
