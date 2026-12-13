-- Stage A: runs, feedback, edited versions and errors.
-- Run by scripts/migrate.sh as signal_owner, inside one transaction.
CREATE SCHEMA signal;

CREATE TABLE signal.run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow text NOT NULL,
  n8n_execution_id text,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed', 'abandoned')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  rows_received int,
  added int,
  duplicates int,
  replays int,
  revisions int,
  quarantined int
);

CREATE TABLE signal.feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source <> ''),
  external_id text NOT NULL CHECK (external_id <> ''),
  customer_key text,
  occurred_at timestamptz NOT NULL,
  redacted_text text NOT NULL CHECK (redacted_text <> '' AND length(redacted_text) <= 4000),
  text_truncated boolean NOT NULL,
  redaction_version text NOT NULL,
  fingerprint text NOT NULL,   -- SHA-256 of the lower-case text
  content_hash text NOT NULL,  -- SHA-256 of customer, time and text
  duplicate_of uuid REFERENCES signal.feedback (id),
  status text NOT NULL CHECK (status IN ('pending', 'duplicate')),
  first_run_id uuid NOT NULL REFERENCES signal.run (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id),
  CHECK ((status = 'duplicate') = (duplicate_of IS NOT NULL))
);
CREATE INDEX feedback_customer_text ON signal.feedback (customer_key, fingerprint);

CREATE TABLE signal.feedback_revision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feedback_id uuid NOT NULL REFERENCES signal.feedback (id),
  customer_key text,
  occurred_at timestamptz NOT NULL,
  redacted_text text NOT NULL CHECK (redacted_text <> '' AND length(redacted_text) <= 4000),
  text_truncated boolean NOT NULL,
  redaction_version text NOT NULL,
  content_hash text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('content_changed', 'content_or_redaction_rules_changed')),
  status text NOT NULL DEFAULT 'needs_review' CHECK (status = 'needs_review'),
  run_id uuid NOT NULL REFERENCES signal.run (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (feedback_id, content_hash)
);

CREATE TABLE signal.errors (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES signal.run (id),
  feedback_id uuid REFERENCES signal.feedback (id),
  row_number int,
  stage text NOT NULL,
  code text NOT NULL,
  attempt int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Opens a run. Runs left open by a crash are closed as abandoned.
CREATE FUNCTION signal.start_run(p_workflow text, p_execution_id text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  UPDATE signal.run SET status = 'abandoned', ended_at = now()
   WHERE workflow = p_workflow AND status = 'running' AND started_at < now() - interval '10 minutes';
  INSERT INTO signal.run (workflow, n8n_execution_id) VALUES (p_workflow, p_execution_id) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Closes a run as failed. Stores a short code only, never an error message that might quote feedback.
CREATE FUNCTION signal.fail_run(p_run_id uuid, p_stage text, p_code text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  UPDATE signal.run SET status = 'failed', ended_at = now() WHERE id = p_run_id AND status = 'running';
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;
  INSERT INTO signal.errors (run_id, stage, code) VALUES (p_run_id, left(p_stage, 100), left(p_code, 100));
  RETURN 'failed';
END $$;

-- Saves one batch. Everything happens in one transaction: all rows are saved or none are.
CREATE FUNCTION signal.ingest_batch(p_run_id uuid, p_redaction_version text, p_rows jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  r jsonb;
  v_text text;
  v_customer text;
  v_at timestamptz;
  v_fingerprint text;
  v_hash text;
  v_old signal.feedback;
  v_original uuid;
  v_outcome text;
  v_rows jsonb := '[]';
  n_added int := 0; n_dup int := 0; n_replay int := 0; n_rev int := 0; n_bad int := 0;
BEGIN
  -- One import at a time, so two overlapping runs cannot both see a record as new.
  PERFORM pg_advisory_xact_lock(hashtext('signal.ingest'));
  PERFORM 1 FROM signal.run WHERE id = p_run_id AND status = 'running' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) ORDER BY (value->>'row_number')::int LOOP
    IF r->>'status' = 'quarantined' THEN
      INSERT INTO signal.errors (run_id, row_number, stage, code)
        SELECT p_run_id, (r->>'row_number')::int, 'validate', reason FROM jsonb_array_elements_text(r->'reasons') AS reason;
      n_bad := n_bad + 1;
      v_outcome := 'quarantined';
    ELSIF r->>'status' = 'accepted' THEN
      v_text := r->>'redacted_text';
      v_customer := nullif(r->>'customer_key', '');
      v_at := (r->>'occurred_at')::timestamptz;
      v_fingerprint := encode(sha256(convert_to(lower(v_text), 'UTF8')), 'hex');
      v_hash := encode(sha256(convert_to(jsonb_build_array(v_customer, extract(epoch FROM v_at), v_fingerprint)::text, 'UTF8')), 'hex');

      SELECT * INTO v_old FROM signal.feedback WHERE source = r->>'source' AND external_id = r->>'external_id';
      IF FOUND THEN
        IF v_old.content_hash = v_hash
           OR EXISTS (SELECT 1 FROM signal.feedback_revision WHERE feedback_id = v_old.id AND content_hash = v_hash) THEN
          n_replay := n_replay + 1;
          v_outcome := 'replay';
        ELSE
          INSERT INTO signal.feedback_revision (feedback_id, customer_key, occurred_at, redacted_text, text_truncated, redaction_version, content_hash, reason, run_id)
            VALUES (v_old.id, v_customer, v_at, v_text, (r->>'text_truncated')::boolean, p_redaction_version, v_hash,
              CASE WHEN v_old.redaction_version = p_redaction_version THEN 'content_changed' ELSE 'content_or_redaction_rules_changed' END, p_run_id);
          n_rev := n_rev + 1;
          v_outcome := 'revision';
        END IF;
      ELSE
        -- An unknown customer is never treated as a match.
        SELECT id INTO v_original FROM signal.feedback
          WHERE customer_key = v_customer AND fingerprint = v_fingerprint AND duplicate_of IS NULL
          ORDER BY created_at, id LIMIT 1;
        INSERT INTO signal.feedback (source, external_id, customer_key, occurred_at, redacted_text, text_truncated, redaction_version, fingerprint, content_hash, duplicate_of, status, first_run_id)
          VALUES (r->>'source', r->>'external_id', v_customer, v_at, v_text, (r->>'text_truncated')::boolean, p_redaction_version, v_fingerprint, v_hash,
            v_original, CASE WHEN v_original IS NULL THEN 'pending' ELSE 'duplicate' END, p_run_id);
        IF v_original IS NULL THEN n_added := n_added + 1; v_outcome := 'added';
        ELSE n_dup := n_dup + 1; v_outcome := 'duplicate'; END IF;
      END IF;
    ELSE
      RAISE EXCEPTION 'unknown_row_status';
    END IF;
    v_rows := v_rows || jsonb_build_object('row_number', (r->>'row_number')::int, 'outcome', v_outcome);
  END LOOP;

  UPDATE signal.run SET status = 'succeeded', ended_at = now(), rows_received = jsonb_array_length(p_rows),
    added = n_added, duplicates = n_dup, replays = n_replay, revisions = n_rev, quarantined = n_bad
    WHERE id = p_run_id;
  RETURN jsonb_build_object('run_id', p_run_id, 'rows_received', jsonb_array_length(p_rows), 'added', n_added,
    'duplicates', n_dup, 'replays', n_replay, 'revisions', n_rev, 'quarantined', n_bad, 'rows', v_rows);
END $$;

-- n8n's user can read tables and call these functions. It cannot write to tables directly.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA signal FROM PUBLIC;
GRANT USAGE ON SCHEMA signal TO signal_app;
GRANT SELECT ON signal.run, signal.feedback, signal.feedback_revision, signal.errors TO signal_app;
GRANT EXECUTE ON FUNCTION signal.start_run(text, text), signal.fail_run(uuid, text, text), signal.ingest_batch(uuid, text, jsonb) TO signal_app;
