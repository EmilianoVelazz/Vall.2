-- Ediciones privadas de informes guardadas por cada usuario ("Mis informes").
-- Aisladas por owner_hash (SHA-256 del correo normalizado) con control de
-- concurrencia optimista (edition_version) y tumbas (deleted_at) para idempotencia.
BEGIN;

CREATE TABLE IF NOT EXISTS public.user_report_editions (
    owner_hash TEXT NOT NULL CHECK (owner_hash ~ '^[a-f0-9]{64}$'),
    edition_id TEXT NOT NULL CHECK (edition_id ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'),
    edition_version INTEGER NOT NULL DEFAULT 1 CHECK (edition_version >= 1),
    title TEXT NOT NULL,
    report JSONB NOT NULL CHECK (jsonb_typeof(report) = 'object'),
    creation_digest TEXT,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_hash, edition_id)
);

CREATE INDEX IF NOT EXISTS idx_user_report_editions_owner_active
    ON public.user_report_editions (owner_hash, updated_at DESC)
    WHERE deleted_at IS NULL;

ALTER TABLE public.user_report_editions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_report_editions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.user_report_editions TO service_role;

DROP POLICY IF EXISTS vall_user_report_editions_service_all ON public.user_report_editions;
CREATE POLICY vall_user_report_editions_service_all ON public.user_report_editions
    FOR ALL TO service_role USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
COMMIT;
