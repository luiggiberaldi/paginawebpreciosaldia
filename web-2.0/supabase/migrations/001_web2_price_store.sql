BEGIN;

-- Apply as the trusted postgres database administrator. The SECURITY DEFINER
-- functions deliberately use postgres (BYPASSRLS); their narrow interfaces and
-- capability checks are the authorization boundary. Never expose its credentials.
-- Provision the singleton price and a capability SHA-256 separately. No seed,
-- client secret, legacy table mutation, or business-journal expiry belongs here.
CREATE SCHEMA pda_web2_private AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA pda_web2_private FROM PUBLIC, anon, authenticated;

CREATE TABLE pda_web2_private.price_config (
    singleton_key text PRIMARY KEY CHECK (singleton_key = 'main'),
    price integer NOT NULL CHECK (price BETWEEN 1 AND 100000),
    compare_price integer NOT NULL CHECK (compare_price BETWEEN price AND 100000),
    revision integer NOT NULL CHECK (revision BETWEEN 1 AND 2147483647),
    updated_at timestamp with time zone NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE TABLE pda_web2_private.credentials (
    singleton_key text PRIMARY KEY CHECK (singleton_key = 'main'),
    capability_sha256 text NOT NULL CHECK (capability_sha256 ~ '^[0-9a-f]{64}$')
);

CREATE TABLE pda_web2_private.price_operations (
    operation_id uuid PRIMARY KEY,
    request_price integer NOT NULL CHECK (request_price BETWEEN 1 AND 100000),
    request_compare_price integer NOT NULL
        CHECK (request_compare_price BETWEEN request_price AND 100000),
    expected_revision integer NOT NULL CHECK (expected_revision BETWEEN 1 AND 2147483647),
    receipt jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(receipt) = 'object'),
    created_at timestamp with time zone NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE TABLE pda_web2_private.rate_buckets (
    scope text NOT NULL CHECK (scope IN ('api', 'chat', 'admin')),
    subject_hash text NOT NULL CHECK (subject_hash ~ '^[0-9a-f]{64}$'),
    window_start timestamp with time zone NOT NULL,
    hits integer NOT NULL CHECK (hits > 0),
    PRIMARY KEY (scope, subject_hash, window_start)
);
CREATE INDEX rate_buckets_expiry_idx ON pda_web2_private.rate_buckets (window_start);

ALTER TABLE pda_web2_private.price_config OWNER TO postgres;
ALTER TABLE pda_web2_private.credentials OWNER TO postgres;
ALTER TABLE pda_web2_private.price_operations OWNER TO postgres;
ALTER TABLE pda_web2_private.rate_buckets OWNER TO postgres;
ALTER TABLE pda_web2_private.price_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.price_config FORCE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.price_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.price_operations FORCE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.rate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE pda_web2_private.rate_buckets FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pda_web2_private.price_config,
    pda_web2_private.credentials, pda_web2_private.price_operations,
    pda_web2_private.rate_buckets FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.web2_get_price()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
    v_price pda_web2_private.price_config%ROWTYPE;
BEGIN
    SELECT * INTO v_price FROM pda_web2_private.price_config WHERE singleton_key = 'main';
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'price_not_initialized';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
        'price', v_price.price, 'comparePrice', v_price.compare_price,
        'revision', v_price.revision, 'updatedAt', v_price.updated_at,
        'source', 'repository', 'persisted', true
    );
END;
$function$;

CREATE FUNCTION public.web2_update_price(
    p_capability text,
    p_price integer,
    p_compare_price integer,
    p_expected_revision integer,
    p_operation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
    v_price pda_web2_private.price_config%ROWTYPE;
    v_operation pda_web2_private.price_operations%ROWTYPE;
    v_receipt jsonb;
BEGIN
    -- Authenticate before validating the payload or reading business data.
    IF p_capability IS NULL OR pg_catalog.length(p_capability) NOT BETWEEN 43 AND 128
        OR NOT EXISTS (
            SELECT 1 FROM pda_web2_private.credentials
            WHERE singleton_key = 'main'
              AND capability_sha256 = pg_catalog.encode(
                  pg_catalog.sha256(pg_catalog.convert_to(p_capability, 'UTF8')), 'hex')
        ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'unauthorized';
    END IF;

    IF p_price IS NULL OR p_price NOT BETWEEN 1 AND 100000
        OR p_compare_price IS NULL OR p_compare_price NOT BETWEEN p_price AND 100000
        OR p_expected_revision IS NULL OR p_expected_revision < 1
        OR p_operation_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_price_request';
    END IF;

    -- The singleton lock serializes revisions and idempotency decisions.
    SELECT * INTO v_price FROM pda_web2_private.price_config
        WHERE singleton_key = 'main' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'price_not_initialized';
    END IF;

    SELECT * INTO v_operation FROM pda_web2_private.price_operations
        WHERE operation_id = p_operation_id;
    IF FOUND THEN
        IF v_operation.request_price = p_price
            AND v_operation.request_compare_price = p_compare_price
            AND v_operation.expected_revision = p_expected_revision THEN
            RETURN v_operation.receipt || pg_catalog.jsonb_build_object('replayed', true);
        END IF;
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'operation_mismatch';
    END IF;

    IF p_expected_revision <> v_price.revision THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'revision_conflict';
    END IF;
    IF v_price.revision = 2147483647 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'revision_exhausted';
    END IF;

    UPDATE pda_web2_private.price_config
       SET price = p_price, compare_price = p_compare_price,
           revision = revision + 1, updated_at = pg_catalog.clock_timestamp()
     WHERE singleton_key = 'main'
     RETURNING * INTO v_price;

    v_receipt := pg_catalog.jsonb_build_object(
        'success', true, 'persisted', true, 'source', 'repository',
        'price', v_price.price, 'comparePrice', v_price.compare_price,
        'revision', v_price.revision, 'operationId', p_operation_id,
        'updatedAt', v_price.updated_at, 'replayed', false
    );
    INSERT INTO pda_web2_private.price_operations (
        operation_id, request_price, request_compare_price, expected_revision, receipt
    ) VALUES (p_operation_id, p_price, p_compare_price, p_expected_revision, v_receipt);
    RETURN v_receipt;
END;
$function$;

CREATE FUNCTION public.web2_consume_rate(
    p_capability text,
    p_scope text,
    p_subject_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
    v_now timestamp with time zone;
    v_window timestamp with time zone;
    v_limit integer;
    v_count integer;
BEGIN
    IF p_capability IS NULL OR pg_catalog.length(p_capability) NOT BETWEEN 43 AND 128
        OR NOT EXISTS (
            SELECT 1 FROM pda_web2_private.credentials
            WHERE singleton_key = 'main'
              AND capability_sha256 = pg_catalog.encode(
                  pg_catalog.sha256(pg_catalog.convert_to(p_capability, 'UTF8')), 'hex')
        ) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'unauthorized';
    END IF;
    IF p_scope IS NULL OR p_scope NOT IN ('api', 'chat', 'admin')
        OR p_subject_hash IS NULL OR p_subject_hash !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_rate_request';
    END IF;

    v_limit := CASE p_scope WHEN 'api' THEN 100 WHEN 'chat' THEN 20 ELSE 12 END;
    v_now := pg_catalog.clock_timestamp();
    v_window := pg_catalog.date_bin(
        INTERVAL '5 minutes', v_now, TIMESTAMP WITH TIME ZONE '1970-01-01 00:00:00+00'
    );

    -- Expire only rate counters, with no more than 100 deletions per call.
    DELETE FROM pda_web2_private.rate_buckets
     WHERE ctid IN (
         SELECT ctid FROM pda_web2_private.rate_buckets
          WHERE window_start < v_window ORDER BY window_start LIMIT 100
     );
    INSERT INTO pda_web2_private.rate_buckets AS bucket (scope, subject_hash, window_start, hits)
    VALUES (p_scope, p_subject_hash, v_window, 1)
    ON CONFLICT (scope, subject_hash, window_start)
    DO UPDATE SET hits = bucket.hits + 1
    RETURNING hits INTO v_count;

    RETURN pg_catalog.jsonb_build_object(
        'allowed', v_count <= v_limit,
        'remaining', GREATEST(0, v_limit - v_count),
        'retryAfter', GREATEST(1, pg_catalog.ceil(
            EXTRACT(EPOCH FROM (v_window + INTERVAL '5 minutes' - v_now))
        )::integer)
    );
END;
$function$;

ALTER FUNCTION public.web2_get_price() OWNER TO postgres;
ALTER FUNCTION public.web2_update_price(text, integer, integer, integer, uuid) OWNER TO postgres;
ALTER FUNCTION public.web2_consume_rate(text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.web2_get_price() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web2_update_price(text, integer, integer, integer, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.web2_consume_rate(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web2_get_price() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web2_update_price(text, integer, integer, integer, uuid)
    TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.web2_consume_rate(text, text, text) TO anon, authenticated;

COMMIT;
