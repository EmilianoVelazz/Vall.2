-- Short-lived, private attachments shared by independently scaled API instances.
BEGIN;
CREATE TABLE IF NOT EXISTS public.chat_attachments (
    id TEXT PRIMARY KEY CHECK (id ~ '^[a-f0-9]{36}$'),
    owner_hash TEXT NOT NULL CHECK (owner_hash ~ '^[a-f0-9]{64}$'),
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 6291456),
    stored_bytes BIGINT NOT NULL CHECK (stored_bytes > 0 AND stored_bytes <= 8388608),
    content_base64 TEXT NOT NULL CHECK (octet_length(content_base64)=stored_bytes),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_chat_attachments_owner_expiry
    ON public.chat_attachments(owner_hash, expires_at);
CREATE INDEX IF NOT EXISTS ix_chat_attachments_expiry
    ON public.chat_attachments(expires_at);
ALTER TABLE public.chat_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_attachments FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, DELETE ON public.chat_attachments TO service_role;
DROP POLICY IF EXISTS vall_chat_attachments_service ON public.chat_attachments;
CREATE POLICY vall_chat_attachments_service ON public.chat_attachments
    FOR ALL TO service_role USING (true) WITH CHECK (true);
NOTIFY pgrst, 'reload schema';
COMMIT;
