-- Stage B: saved analysis, time-limited claims (leases) and limited retries.
-- Run by scripts/migrate.sh as signal_owner, inside one transaction.
ALTER TABLE signal.feedback DROP CONSTRAINT feedback_status_check;
ALTER TABLE signal.feedback
  ADD CONSTRAINT feedback_status_check CHECK (status IN ('pending', 'processing', 'analyzed', 'analysis_failed', 'duplicate')),
  ADD COLUMN attempts int NOT NULL DEFAULT 0,
  ADD COLUMN repair_used boolean NOT NULL DEFAULT false,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN lease_run_id uuid REFERENCES signal.run (id),
  ADD COLUMN lease_until timestamptz,
  ADD CONSTRAINT feedback_lease_check CHECK ((status = 'processing') = (lease_run_id IS NOT NULL AND lease_until IS NOT NULL));
CREATE INDEX feedback_work ON signal.feedback (created_at, id) WHERE status IN ('pending', 'processing');

ALTER TABLE signal.run
  ADD COLUMN claimed int NOT NULL DEFAULT 0,   -- includes repeat attempts
  ADD COLUMN analyzed int NOT NULL DEFAULT 0,
  ADD COLUMN retried int NOT NULL DEFAULT 0,
  ADD COLUMN failed int NOT NULL DEFAULT 0;

CREATE TABLE signal.analysis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES signal.feedback (id),
  run_id uuid NOT NULL REFERENCES signal.run (id),
  category text NOT NULL CHECK (category IN ('bug', 'feature_request', 'usability', 'performance', 'integration', 'billing', 'praise', 'other')),
  theme_key text NOT NULL CHECK (theme_key IN ('login_access', 'exports_reporting', 'onboarding', 'latency', 'notifications', 'integrations', 'billing', 'general_praise', 'other')),
  sentiment text NOT NULL CHECK (sentiment IN ('positive', 'neutral', 'negative', 'mixed')),
  severity int NOT NULL CHECK (severity BETWEEN 1 AND 5),
  summary text NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
  evidence_excerpt text CHECK (length(evidence_excerpt) BETWEEN 1 AND 4000),
  confidence text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  ambiguous boolean NOT NULL,
  severity_reason text,
  review_flags text[] NOT NULL,
  model_id text NOT NULL,
  prompt_version text NOT NULL,
  is_ai_generated boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (feedback_id, prompt_version, model_id)
);

-- Closing a run as failed now also releases the records it was holding.
CREATE OR REPLACE FUNCTION signal.fail_run(p_run_id uuid, p_stage text, p_code text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE signal.run SET status = 'failed', ended_at = now() WHERE id = p_run_id AND status = 'running';
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;
  INSERT INTO signal.errors (run_id, stage, code) VALUES (p_run_id, left(p_stage, 100), left(p_code, 100));
  -- Expired rather than reset, so claim_batch applies the attempt limit in one place.
  UPDATE signal.feedback SET lease_until = now() - interval '1 second' WHERE status = 'processing' AND lease_run_id = p_run_id;
  RETURN 'failed';
END $$;

-- Hands out the next records to analyze. A claim counts as an attempt, so a record that keeps crashing runs is bounded too.
CREATE FUNCTION signal.claim_batch(p_run_id uuid, p_batch_size int, p_max_claims int, p_lease_seconds int, p_max_attempts int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_claimed int;
  v_limit int;
  v_gave_up int;
  v_records jsonb;
  v_wait int := 0;
BEGIN
  IF p_batch_size NOT BETWEEN 1 AND 100 OR p_max_claims NOT BETWEEN 1 AND 1000 OR p_lease_seconds NOT BETWEEN 1 AND 3600 OR p_max_attempts NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'invalid_limits';
  END IF;
  SELECT r.claimed INTO v_claimed FROM signal.run r WHERE r.id = p_run_id AND r.status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;

  -- Expired claims with no attempts left are closed as failed.
  WITH expired AS (
    SELECT f.id FROM signal.feedback f
     WHERE f.status = 'processing' AND f.lease_until < now() AND f.attempts >= p_max_attempts
     FOR UPDATE SKIP LOCKED
  ), closed AS (
    UPDATE signal.feedback f SET status = 'analysis_failed', lease_run_id = NULL, lease_until = NULL
      FROM expired e WHERE f.id = e.id RETURNING f.id, f.attempts
  ), logged AS (
    INSERT INTO signal.errors (run_id, feedback_id, stage, code, attempt)
      SELECT p_run_id, c.id, 'analyze', 'claim_expired', c.attempts FROM closed c RETURNING 1
  )
  SELECT count(*) INTO v_gave_up FROM logged;

  v_limit := greatest(0, least(p_batch_size, p_max_claims - v_claimed));
  WITH due AS (
    SELECT f.id FROM signal.feedback f
     WHERE (f.status = 'pending' AND (f.next_attempt_at IS NULL OR f.next_attempt_at <= now()))
        OR (f.status = 'processing' AND f.lease_until < now() AND f.attempts < p_max_attempts)
     ORDER BY f.created_at, f.id LIMIT v_limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE signal.feedback f SET status = 'processing', attempts = f.attempts + 1, next_attempt_at = NULL,
           lease_run_id = p_run_id, lease_until = now() + make_interval(secs => p_lease_seconds)
      FROM due d WHERE f.id = d.id
      RETURNING f.id, f.source, f.external_id, f.redacted_text, f.text_truncated, f.attempts, f.repair_used, f.created_at
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('feedback_id', c.id, 'record_id', c.source || ':' || c.external_id,
           'redacted_text', c.redacted_text, 'text_truncated', c.text_truncated, 'attempt', c.attempts, 'is_repair', c.repair_used)
           ORDER BY c.created_at, c.id), '[]'::jsonb)
    INTO v_records FROM claimed c;

  -- Nothing is due yet, but a retry is waiting: tell n8n how long to pause.
  IF jsonb_array_length(v_records) = 0 AND v_limit > 0 THEN
    -- The count check matters: greatest() ignores nulls, so without it an empty queue would wait forever.
    SELECT CASE WHEN count(*) = 0 THEN 0 ELSE least(30, greatest(1, ceil(extract(epoch FROM min(f.next_attempt_at) - now()))))::int END
      INTO v_wait FROM signal.feedback f WHERE f.status = 'pending' AND f.next_attempt_at IS NOT NULL;
  END IF;

  UPDATE signal.run r SET claimed = r.claimed + jsonb_array_length(v_records), failed = r.failed + v_gave_up WHERE r.id = p_run_id;
  RETURN jsonb_build_object('records', v_records, 'count', jsonb_array_length(v_records), 'wait_seconds', v_wait);
END $$;

-- Saves one batch of results in one transaction. Results from a claim that has since moved on are ignored.
CREATE FUNCTION signal.save_analysis(p_run_id uuid, p_results jsonb, p_model_id text, p_prompt_version text, p_max_attempts int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r jsonb;
  a jsonb;
  v signal.feedback;
  n_done int := 0; n_retry int := 0; n_failed int := 0; n_stale int := 0;
BEGIN
  PERFORM 1 FROM signal.run WHERE id = p_run_id AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_results) ORDER BY value->>'feedback_id' LOOP
    SELECT * INTO v FROM signal.feedback f
     WHERE f.id = (r->>'feedback_id')::uuid AND f.status = 'processing' AND f.lease_run_id = p_run_id AND f.attempts = (r->>'attempt')::int
     FOR UPDATE;
    IF NOT FOUND THEN n_stale := n_stale + 1; CONTINUE; END IF;

    IF r->>'outcome' = 'analyzed' THEN
      a := r->'analysis';
      IF a->>'evidence_excerpt' IS NOT NULL AND strpos(v.redacted_text, a->>'evidence_excerpt') = 0 THEN
        RAISE EXCEPTION 'evidence_not_in_source';
      END IF;
      INSERT INTO signal.analysis (feedback_id, run_id, category, theme_key, sentiment, severity, summary, evidence_excerpt, confidence, ambiguous, severity_reason, review_flags, model_id, prompt_version, is_ai_generated)
        VALUES (v.id, p_run_id, a->>'category', a->>'theme_key', a->>'sentiment', (a->>'severity')::int, a->>'summary', a->>'evidence_excerpt', a->>'confidence', (a->>'ambiguous')::boolean,
          r->>'severity_reason', ARRAY(SELECT jsonb_array_elements_text(r->'review_flags')), p_model_id, p_prompt_version, (r->>'is_ai_generated')::boolean);
      UPDATE signal.feedback SET status = 'analyzed', lease_run_id = NULL, lease_until = NULL WHERE id = v.id;
      n_done := n_done + 1;

    ELSIF r->>'outcome' IN ('transient_error', 'invalid_output') THEN
      INSERT INTO signal.errors (run_id, feedback_id, stage, code, attempt)
        SELECT p_run_id, v.id, 'analyze', left(c, 100), v.attempts FROM jsonb_array_elements_text(r->'codes') AS c;
      IF v.attempts >= p_max_attempts OR (r->>'outcome' = 'invalid_output' AND v.repair_used) THEN
        UPDATE signal.feedback SET status = 'analysis_failed', lease_run_id = NULL, lease_until = NULL WHERE id = v.id;
        n_failed := n_failed + 1;
      ELSIF r->>'outcome' = 'invalid_output' THEN
        -- One repair attempt, straight away.
        UPDATE signal.feedback SET status = 'pending', repair_used = true, lease_run_id = NULL, lease_until = NULL WHERE id = v.id;
        n_retry := n_retry + 1;
      ELSE
        -- Wait about 2, then 4, then 8 seconds, varied by up to half so retries do not arrive together.
        UPDATE signal.feedback SET status = 'pending', lease_run_id = NULL, lease_until = NULL,
               next_attempt_at = now() + make_interval(secs => power(2, v.attempts) * (0.5 + random())) WHERE id = v.id;
        n_retry := n_retry + 1;
      END IF;
    ELSE
      RAISE EXCEPTION 'unknown_outcome';
    END IF;
  END LOOP;

  UPDATE signal.run x SET analyzed = x.analyzed + n_done, retried = x.retried + n_retry, failed = x.failed + n_failed WHERE x.id = p_run_id;
  RETURN jsonb_build_object('analyzed', n_done, 'retry', n_retry, 'failed', n_failed, 'stale', n_stale);
END $$;

CREATE FUNCTION signal.finish_run(p_run_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v signal.run;
BEGIN
  UPDATE signal.run SET status = 'succeeded', ended_at = now() WHERE id = p_run_id AND status = 'running' RETURNING * INTO v;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;
  RETURN jsonb_build_object('run_id', v.id, 'claimed', v.claimed, 'analyzed', v.analyzed, 'retried', v.retried, 'failed', v.failed,
    'still_waiting', (SELECT count(*) FROM signal.feedback f WHERE f.status IN ('pending', 'processing')),
    'critical', (SELECT count(*) FROM signal.analysis a WHERE a.run_id = v.id AND a.severity = 5),
    'needs_review', (SELECT count(*) FROM signal.analysis a WHERE a.run_id = v.id AND cardinality(a.review_flags) > 0));
END $$;

-- Used by W06 when n8n reports that a workflow crashed. Stores where it stopped, never the error text.
CREATE FUNCTION signal.record_crash(p_workflow text, p_execution_id text, p_stage text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_id uuid; v_status text;
BEGIN
  SELECT id, status INTO v_id, v_status FROM signal.run WHERE n8n_execution_id = p_execution_id AND workflow = p_workflow ORDER BY started_at DESC LIMIT 1;
  IF v_status = 'running' THEN
    PERFORM signal.fail_run(v_id, p_stage, 'workflow_crashed');
    RETURN 'run_closed';
  ELSIF v_status IS NOT NULL THEN
    RETURN 'already_recorded';
  END IF;
  INSERT INTO signal.run (workflow, n8n_execution_id, status, ended_at) VALUES (left(p_workflow, 100), left(p_execution_id, 100), 'failed', now()) RETURNING id INTO v_id;
  INSERT INTO signal.errors (run_id, stage, code) VALUES (v_id, left(p_stage, 100), 'workflow_crashed');
  RETURN 'crash_recorded';
END $$;

-- For a person, not n8n: gives failed records a fresh set of attempts.
CREATE FUNCTION signal.requeue_failed() RETURNS int
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE n int;
BEGIN
  UPDATE signal.feedback SET status = 'pending', attempts = 0, repair_used = false, next_attempt_at = NULL WHERE status = 'analysis_failed';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION signal.claim_batch(uuid, int, int, int, int), signal.save_analysis(uuid, jsonb, text, text, int), signal.finish_run(uuid), signal.record_crash(text, text, text), signal.requeue_failed() FROM PUBLIC;
GRANT SELECT ON signal.analysis TO signal_app;
GRANT EXECUTE ON FUNCTION signal.claim_batch(uuid, int, int, int, int), signal.save_analysis(uuid, jsonb, text, text, int), signal.finish_run(uuid), signal.record_crash(text, text, text) TO signal_app;
