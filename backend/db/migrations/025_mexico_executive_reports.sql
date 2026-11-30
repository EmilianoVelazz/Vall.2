-- Informes ejecutivos de México. Privados: el backend los expone sólo a
-- sesiones autenticadas y persiste con service_role o conexión de servidor.
BEGIN;

CREATE TABLE IF NOT EXISTS public.mexico_executive_reports (
    report_key TEXT PRIMARY KEY CHECK (report_key IN ('mx_overview', 'mx_bolsa', 'mx_proteins', 'mx_production')),
    title TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 3,
    report JSONB NOT NULL CHECK (jsonb_typeof(report) = 'object'),
    source_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    generated_at TIMESTAMPTZ NOT NULL,
    next_refresh_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mexico_executive_reports_refresh
    ON public.mexico_executive_reports (next_refresh_at);

ALTER TABLE public.mexico_executive_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mexico_executive_reports FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.mexico_executive_reports TO service_role;

DROP POLICY IF EXISTS vall_mexico_reports_service_all ON public.mexico_executive_reports;
CREATE POLICY vall_mexico_reports_service_all ON public.mexico_executive_reports
    FOR ALL TO service_role USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
COMMIT;
