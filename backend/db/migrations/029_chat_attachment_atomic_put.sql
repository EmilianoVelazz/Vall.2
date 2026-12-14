-- Enforce shared attachment quotas atomically for Supabase REST writes.
BEGIN;
CREATE OR REPLACE FUNCTION public.vall_chat_attachment_put(
    p_id text,
    p_owner_hash text,
    p_name text,
    p_type text,
    p_size_bytes bigint,
    p_content_base64 text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
    current_time_at timestamptz;
    stored_bytes bigint := pg_catalog.octet_length(p_content_base64);
    total_count bigint;
    total_bytes numeric;
    owner_count bigint;
    owner_bytes numeric;
BEGIN
    IF p_id IS NULL OR p_id !~ '^[a-f0-9]{36}$'
        OR p_owner_hash IS NULL OR p_owner_hash !~ '^[a-f0-9]{64}$'
        OR p_name IS NULL OR p_name = '' OR pg_catalog.length(p_name) > 120
        OR p_type IS NULL
        OR p_size_bytes IS NULL OR p_size_bytes <= 0 OR p_size_bytes > 6291456
        OR p_content_base64 IS NULL
        OR stored_bytes <= 0 OR stored_bytes > 8388608
        OR p_content_base64 !~ '^[A-Za-z0-9+/]*={0,2}$'
        OR pg_catalog.length(p_content_base64) % 4 <> 0
        OR pg_catalog.octet_length(pg_catalog.decode(p_content_base64, 'base64')) <> p_size_bytes THEN
        RAISE EXCEPTION 'CHAT_ATTACHMENT_INVALID';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(74621, 9287);
    current_time_at := pg_catalog.clock_timestamp();
    DELETE FROM public.chat_attachments WHERE expires_at <= current_time_at;

    SELECT count(*), coalesce(sum(stored_bytes), 0)
        INTO total_count, total_bytes
        FROM public.chat_attachments WHERE expires_at > current_time_at;
    SELECT count(*), coalesce(sum(stored_bytes), 0)
        INTO owner_count, owner_bytes
        FROM public.chat_attachments
        WHERE owner_hash = p_owner_hash AND expires_at > current_time_at;

    IF owner_count >= 10 OR owner_bytes + stored_bytes > 41943040 THEN
        RETURN 'owner';
    END IF;
    IF total_count >= 200 OR total_bytes + stored_bytes > 134217728 THEN
        RETURN 'capacity';
    END IF;

    INSERT INTO public.chat_attachments (
        id, owner_hash, name, type, size_bytes, stored_bytes, content_base64, expires_at
    ) VALUES (
        p_id, p_owner_hash, p_name, p_type, p_size_bytes, stored_bytes, p_content_base64,
        current_time_at + interval '30 minutes'
    );
    RETURN 'stored';
END;
$$;

REVOKE ALL ON FUNCTION public.vall_chat_attachment_put(text, text, text, text, bigint, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vall_chat_attachment_put(text, text, text, text, bigint, text)
    TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;