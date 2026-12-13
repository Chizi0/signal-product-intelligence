-- Stage C: saved period snapshots and digests.
-- Run by scripts/migrate.sh as signal_owner, inside one transaction.

-- One saved calculation for a period. Recalculating adds a version and never overwrites,
-- so a later decision can always show the evidence the PM saw.
CREATE TABLE signal.period_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  window_start timestamptz NOT NULL,
  window_end timestamptz NOT NULL,
  formula_version text NOT NULL CHECK (formula_version <> ''),
  version int NOT NULL,
  content_hash text NOT NULL,
  report jsonb NOT NULL,
  run_id uuid NOT NULL REFERENCES signal.run (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (window_start < window_end),
  UNIQUE (window_start, window_end, formula_version, version)
);

CREATE TABLE signal.theme_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_snapshot_id uuid NOT NULL REFERENCES signal.period_snapshot (id),
  theme_key text NOT NULL,
  rank int NOT NULL,
  score int NOT NULL CHECK (score BETWEEN 0 AND 100),
  record_count int NOT NULL CHECK (record_count > 0),
  distinct_sources int NOT NULL,
  distinct_customers int,  -- null when no customer is known
  severity_mean numeric NOT NULL,
  UNIQUE (period_snapshot_id, theme_key)
);

-- Links each scored theme to the exact analysis it was built from.
CREATE TABLE signal.theme_snapshot_evidence (
  theme_snapshot_id uuid NOT NULL REFERENCES signal.theme_snapshot (id),
  analysis_id uuid NOT NULL REFERENCES signal.analysis (id),
  PRIMARY KEY (theme_snapshot_id, analysis_id)
);

CREATE TABLE signal.digest (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_snapshot_id uuid NOT NULL REFERENCES signal.period_snapshot (id),
  previous_snapshot_id uuid REFERENCES signal.period_snapshot (id),
  markdown text NOT NULL CHECK (markdown <> ''),
  content_hash text NOT NULL,
  run_id uuid NOT NULL REFERENCES signal.run (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (period_snapshot_id, content_hash)
);

-- The latest analysis of each record, with its text ready for reports.
CREATE VIEW signal.current_analysis AS
  SELECT DISTINCT ON (a.feedback_id) a.*, f.source, f.external_id, f.source || ':' || f.external_id AS record_id, f.customer_key, f.occurred_at, f.fingerprint
    FROM signal.analysis a JOIN signal.feedback f ON f.id = a.feedback_id
   WHERE f.status = 'analyzed'
   ORDER BY a.feedback_id, a.created_at DESC, a.id;

-- Everything needed to score one period. The start is included and the end is not.
CREATE FUNCTION signal.load_period(p_start timestamptz, p_end timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH period AS (
    SELECT a.*, row_number() OVER (ORDER BY a.occurred_at, a.source, a.external_id) AS n
      FROM signal.current_analysis a WHERE a.occurred_at >= p_start AND a.occurred_at < p_end
  )
  SELECT jsonb_build_object(
    'records', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'row_number', p.n, 'status', 'analyzed', 'analysis_id', p.id, 'record_id', p.record_id, 'source', p.source, 'customer_key', p.customer_key,
        'occurred_at', to_char(p.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'same_text_as', coalesce((SELECT jsonb_agg(o.record_id ORDER BY o.n) FROM period o WHERE o.fingerprint = p.fingerprint AND o.n < p.n), '[]'::jsonb),
        'analysis', jsonb_build_object('category', p.category, 'theme_key', p.theme_key, 'sentiment', p.sentiment, 'severity', p.severity, 'summary', p.summary,
          'evidence_excerpt', p.evidence_excerpt, 'confidence', p.confidence, 'ambiguous', p.ambiguous),
        'provenance', jsonb_build_object('severity_reason', p.severity_reason, 'model_id', p.model_id, 'prompt_version', p.prompt_version, 'is_ai_generated', p.is_ai_generated),
        'review_flags', to_jsonb(p.review_flags), 'reasons', '[]'::jsonb) ORDER BY p.n) FROM period p), '[]'::jsonb),
    'counts', (SELECT jsonb_build_object(
        'records', count(*),
        'analyzed', count(*) FILTER (WHERE f.status = 'analyzed'),
        'duplicates', count(*) FILTER (WHERE f.status = 'duplicate'),
        'waiting_for_analysis', count(*) FILTER (WHERE f.status IN ('pending', 'processing')),
        'analysis_failed', count(*) FILTER (WHERE f.status = 'analysis_failed'),
        'edited_waiting_for_review', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM signal.feedback_revision v WHERE v.feedback_id = f.id)))
      FROM signal.feedback f WHERE f.occurred_at >= p_start AND f.occurred_at < p_end))
$$;

-- Saves a calculation and closes the run. An unchanged result returns the existing version instead of adding one.
CREATE FUNCTION signal.save_snapshot(p_run_id uuid, p_start timestamptz, p_end timestamptz, p_formula text, p_report jsonb, p_themes jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_hash text := encode(sha256(convert_to(jsonb_build_array(p_report, p_themes)::text, 'UTF8')), 'hex');
  v_last signal.period_snapshot;
  v_id uuid;
  v_theme uuid;
  v_version int;
  v_links int;
  t jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('signal.snapshot'));
  UPDATE signal.run SET status = 'succeeded', ended_at = now() WHERE id = p_run_id AND status = 'running';
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;

  SELECT * INTO v_last FROM signal.period_snapshot s
   WHERE s.window_start = p_start AND s.window_end = p_end AND s.formula_version = p_formula ORDER BY s.version DESC LIMIT 1;
  IF v_last.content_hash = v_hash THEN
    RETURN jsonb_build_object('snapshot_id', v_last.id, 'version', v_last.version, 'is_new', false);
  END IF;

  v_version := coalesce(v_last.version, 0) + 1;
  INSERT INTO signal.period_snapshot (window_start, window_end, formula_version, version, content_hash, report, run_id)
    VALUES (p_start, p_end, p_formula, v_version, v_hash, p_report, p_run_id) RETURNING id INTO v_id;
  FOR t IN SELECT value FROM jsonb_array_elements(p_themes) LOOP
    INSERT INTO signal.theme_snapshot (period_snapshot_id, theme_key, rank, score, record_count, distinct_sources, distinct_customers, severity_mean)
      VALUES (v_id, t->>'theme_key', (t->>'rank')::int, (t->>'score')::int, (t->>'record_count')::int, (t->>'distinct_sources')::int, (t->>'distinct_customers')::int, (t->>'severity_mean')::numeric)
      RETURNING id INTO v_theme;
    -- Evidence must be real, belong to this theme and fall inside the period.
    INSERT INTO signal.theme_snapshot_evidence (theme_snapshot_id, analysis_id)
      SELECT v_theme, a.id FROM jsonb_array_elements_text(t->'analysis_ids') AS x
        JOIN signal.analysis a ON a.id = x::uuid JOIN signal.feedback f ON f.id = a.feedback_id
       WHERE a.theme_key = t->>'theme_key' AND f.occurred_at >= p_start AND f.occurred_at < p_end;
    GET DIAGNOSTICS v_links = ROW_COUNT;
    IF v_links <> (t->>'record_count')::int THEN RAISE EXCEPTION 'evidence_does_not_match_count'; END IF;
  END LOOP;
  RETURN jsonb_build_object('snapshot_id', v_id, 'version', v_version, 'is_new', true);
END $$;

-- The latest saved version of a period, and of the period of the same length just before it.
CREATE FUNCTION signal.load_digest(p_start timestamptz, p_end timestamptz, p_formula text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_now signal.period_snapshot;
  v_before signal.period_snapshot;
BEGIN
  SELECT * INTO v_now FROM signal.period_snapshot s WHERE s.window_start = p_start AND s.window_end = p_end AND s.formula_version = p_formula ORDER BY s.version DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'no_snapshot_for_period'; END IF;
  SELECT * INTO v_before FROM signal.period_snapshot s WHERE s.window_start = p_start - (p_end - p_start) AND s.window_end = p_start AND s.formula_version = p_formula ORDER BY s.version DESC LIMIT 1;
  RETURN jsonb_build_object(
    'current', jsonb_build_object('id', v_now.id, 'version', v_now.version, 'report', v_now.report),
    'previous', CASE WHEN v_before.id IS NULL THEN NULL ELSE jsonb_build_object('id', v_before.id, 'version', v_before.version, 'report', v_before.report) END,
    'analyzed_since', (SELECT count(*) FROM signal.current_analysis a WHERE a.occurred_at >= p_start AND a.occurred_at < p_end AND a.created_at > v_now.created_at),
    -- Critical reports are never hidden by the choice of period.
    'other_critical', coalesce((SELECT jsonb_agg(jsonb_build_object('record_id', a.record_id, 'theme_key', a.theme_key,
        'occurred_at', to_char(a.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'why_escalated', a.severity_reason, 'evidence_excerpt', a.evidence_excerpt)
        ORDER BY a.occurred_at, a.record_id) FROM signal.current_analysis a WHERE a.severity = 5 AND NOT (a.occurred_at >= p_start AND a.occurred_at < p_end)), '[]'::jsonb));
END $$;

-- Saves a digest and closes the run. The same digest is stored once.
CREATE FUNCTION signal.save_digest(p_run_id uuid, p_snapshot_id uuid, p_previous_id uuid, p_markdown text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  v_hash text := encode(sha256(convert_to(p_markdown, 'UTF8')), 'hex');
  v_id uuid;
BEGIN
  UPDATE signal.run SET status = 'succeeded', ended_at = now() WHERE id = p_run_id AND status = 'running';
  IF NOT FOUND THEN RAISE EXCEPTION 'run_not_open'; END IF;
  INSERT INTO signal.digest (period_snapshot_id, previous_snapshot_id, markdown, content_hash, run_id)
    VALUES (p_snapshot_id, p_previous_id, p_markdown, v_hash, p_run_id) ON CONFLICT (period_snapshot_id, content_hash) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('digest_id', v_id, 'is_new', true); END IF;
  RETURN jsonb_build_object('digest_id', (SELECT d.id FROM signal.digest d WHERE d.period_snapshot_id = p_snapshot_id AND d.content_hash = v_hash), 'is_new', false);
END $$;

REVOKE ALL ON FUNCTION signal.load_period(timestamptz, timestamptz), signal.save_snapshot(uuid, timestamptz, timestamptz, text, jsonb, jsonb), signal.load_digest(timestamptz, timestamptz, text), signal.save_digest(uuid, uuid, uuid, text) FROM PUBLIC;
GRANT SELECT ON signal.period_snapshot, signal.theme_snapshot, signal.theme_snapshot_evidence, signal.digest, signal.current_analysis TO signal_app;
GRANT EXECUTE ON FUNCTION signal.load_period(timestamptz, timestamptz), signal.save_snapshot(uuid, timestamptz, timestamptz, text, jsonb, jsonb), signal.load_digest(timestamptz, timestamptz, text), signal.save_digest(uuid, uuid, uuid, text) TO signal_app;
