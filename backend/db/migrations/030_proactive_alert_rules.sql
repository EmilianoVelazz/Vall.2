-- Persistencia duradera de reglas e historial de alertas ejecutivas proactivas.
-- Acceso exclusivo de servidor (service_role) con RLS habilitado.
BEGIN;

CREATE TABLE IF NOT EXISTS public.proactive_alert_rules (
  account_email TEXT PRIMARY KEY CHECK (
    account_email = lower(btrim(account_email))
    AND length(account_email) BETWEEN 3 AND 320
  ),
  rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sent_at TIMESTAMPTZ,
  last_test_at_ms BIGINT,
  last_sent_by_key JSONB NOT NULL DEFAULT '{}'::jsonb,
  history JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proactive_alert_rules_enabled_idx
  ON public.proactive_alert_rules (((rules->>'enabled')::boolean))
  WHERE (rules->>'enabled') = 'true';

ALTER TABLE public.proactive_alert_rules ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.proactive_alert_rules FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.proactive_alert_rules TO service_role;

DROP POLICY IF EXISTS proactive_alert_rules_server ON public.proactive_alert_rules;
CREATE POLICY proactive_alert_rules_server
  ON public.proactive_alert_rules
  TO service_role
  USING (true)
  WITH CHECK (true);

NOTIFY pgrst, 'reload schema';

COMMIT;
