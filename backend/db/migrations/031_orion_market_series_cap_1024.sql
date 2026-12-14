-- Amplía el cupo de series físicas en orion_market_series de 256 a 1024 para
-- alojar el catálogo expandido de plazas SNIIM México, USDA, EU DG AGRI y LATAM.
BEGIN;

CREATE OR REPLACE FUNCTION public.orion_observe_market_series(observations JSONB)
RETURNS VOID LANGUAGE plpgsql SET search_path=public AS $$
DECLARE r RECORD;
BEGIN
    IF jsonb_typeof(observations)<>'array' OR jsonb_array_length(observations)>128 THEN
        RAISE EXCEPTION 'Lote de observaciones inválido';
    END IF;
    -- Serialize capacity checks and writes without modifying issued forecasts.
    PERFORM pg_advisory_xact_lock(158254015);
    FOR r IN SELECT * FROM jsonb_to_recordset(observations) AS x(key TEXT,identity JSONB,date DATE,value NUMERIC) LOOP
        IF r.date>(NOW() AT TIME ZONE 'UTC')::date OR r.key !~ '^[a-f0-9]{64}$'
            OR r.value<=0 OR r.value>=1e12 OR jsonb_typeof(r.identity)<>'object' THEN
            RAISE EXCEPTION 'Observación fuera de rango';
        END IF;
        IF NOT EXISTS(SELECT 1 FROM public.orion_market_series WHERE key=r.key)
            AND (SELECT COUNT(*) FROM public.orion_market_series)>=1024 THEN
            RAISE EXCEPTION 'Cupo de series agotado';
        END IF;
        INSERT INTO public.orion_market_series(key,identity) VALUES(r.key,r.identity) ON CONFLICT DO NOTHING;
        IF EXISTS(SELECT 1 FROM public.orion_market_series WHERE key=r.key AND identity<>r.identity) THEN
            RAISE EXCEPTION 'La identidad de una serie no se reemplaza';
        END IF;
        INSERT INTO public.orion_market_observations(series_key,date,value) VALUES(r.key,r.date,r.value)
            ON CONFLICT(series_key,date) DO UPDATE
            SET value=EXCLUDED.value,revised=public.orion_market_observations.revised OR public.orion_market_observations.value<>EXCLUDED.value;
        DELETE FROM public.orion_market_observations WHERE series_key=r.key AND date NOT IN
            (SELECT date FROM public.orion_market_observations WHERE series_key=r.key ORDER BY date DESC LIMIT 740);
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.orion_observe_market_series(JSONB) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.orion_observe_market_series(JSONB) TO service_role;

COMMIT;
