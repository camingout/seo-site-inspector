-- Runs against a disposable PostgreSQL database after applying Drizzle migrations.
-- Every negative case must be rejected by PostgreSQL itself.
DO $$
DECLARE
  project_id uuid;
  audit_a uuid;
  audit_b uuid;
  url_a uuid;
  url_b uuid;
  url_target uuid;
  run_a uuid;
  run_b uuid;
  session_a uuid;
  session_b uuid;
  observation_a text := 'audit-a-observation';
  observation_b text := 'audit-b-observation';
BEGIN
  INSERT INTO projects (name, domain) VALUES ('integration-a', 'a.example') RETURNING id INTO project_id;
  INSERT INTO audits (project_id, start_url) VALUES (project_id, 'https://a.example') RETURNING id INTO audit_a;
  INSERT INTO audits (project_id, start_url) VALUES (project_id, 'https://b.example') RETURNING id INTO audit_b;
  INSERT INTO urls (audit_id, original_url, normalized_url) VALUES (audit_a, 'https://a.example/', 'https://a.example/') RETURNING id INTO url_a;
  INSERT INTO urls (audit_id, original_url, normalized_url) VALUES (audit_b, 'https://b.example/', 'https://b.example/') RETURNING id INTO url_b;
  INSERT INTO urls (audit_id, original_url, normalized_url) VALUES (audit_a, 'https://a.example/target', 'https://a.example/target') RETURNING id INTO url_target;
  INSERT INTO check_runs (audit_id, checks_version) VALUES (audit_a, 'integration') RETURNING id INTO run_a;
  INSERT INTO check_runs (audit_id, checks_version) VALUES (audit_b, 'integration') RETURNING id INTO run_b;

  INSERT INTO audit_crawl_sessions (audit_id, kind, status)
    VALUES (audit_a, 'express', 'running') RETURNING id INTO session_a;
  INSERT INTO audit_crawl_sessions (audit_id, kind, status)
    VALUES (audit_b, 'express', 'running') RETURNING id INTO session_b;
  BEGIN
    INSERT INTO audit_crawl_sessions (audit_id, kind) VALUES (audit_a, 'express');
    RAISE EXCEPTION 'duplicate audit session kind unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  INSERT INTO page_observations
    (cache_key, audit_id, requested_url, fetch_policy, status, lease_token, lease_expires_at)
    VALUES (observation_a, audit_a, 'https://a.example/', '{}'::jsonb, 'leased',
      '00000000-0000-4000-8000-000000000001', now() + interval '1 minute');
  INSERT INTO page_observations
    (cache_key, audit_id, requested_url, fetch_policy, status, lease_token, lease_expires_at)
    VALUES (observation_b, audit_b, 'https://b.example/', '{}'::jsonb, 'leased',
      '00000000-0000-4000-8000-000000000002', now() + interval '1 minute');
  INSERT INTO crawl_session_pages (audit_id, session_id, normalized_url, requested_url, observation_cache_key)
    VALUES (audit_a, session_a, 'https://a.example/', 'https://a.example/', observation_a);
  BEGIN
    INSERT INTO crawl_session_pages (audit_id, session_id, normalized_url, requested_url)
      VALUES (audit_a, session_b, 'https://b.example/', 'https://b.example/');
    RAISE EXCEPTION 'cross-audit session page unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO crawl_session_pages (audit_id, session_id, normalized_url, requested_url, observation_cache_key)
      VALUES (audit_a, session_a, 'https://a.example/other', 'https://a.example/other', observation_b);
    RAISE EXCEPTION 'session page with wrong audit observation unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO audit_provisional_reports (audit_id, session_id, schema_version, report, generated_at)
      VALUES (audit_a, session_b, 'v1', '{}'::jsonb, now());
    RAISE EXCEPTION 'cross-audit provisional report unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
    VALUES (audit_a, url_a, url_a, 'https://a.example/', '/', 'anchor', 0, 'internal');
  INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
    VALUES (audit_a, run_a, 'integration', 'integration', 'site', 'notice', 'passed', NULL, 'site result', 'site-result');
  INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
    VALUES (audit_a, url_a, url_target, 'https://a.example/target', '/target', 'anchor', 1, 'internal');
  INSERT INTO sitemap_entries (audit_id, sitemap_url, raw_url, normalized_url, status, url_id)
    VALUES (audit_a, 'https://a.example/sitemap.xml', 'https://a.example/target', 'https://a.example/target', 'valid', url_target);
  INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
    VALUES (audit_a, run_a, 'target-check', 'integration', 'page', 'notice', 'failed', url_target, 'target evidence', 'target-evidence');

  -- Both ends of a link must belong to the declared audit.
  BEGIN
    INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
      VALUES (audit_a, url_b, url_a, 'https://a.example/', 'https://a.example/', 'anchor', 2, 'internal');
    RAISE EXCEPTION 'cross-audit link source unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
      VALUES (audit_a, url_a, url_b, 'https://b.example/', 'https://b.example/', 'anchor', 3, 'internal');
    RAISE EXCEPTION 'cross-audit link target unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
      VALUES (audit_a, url_a, url_a, 'https://a.example/', '/duplicate', 'anchor', 0, 'internal');
    RAISE EXCEPTION 'duplicate link occurrence unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
      VALUES (audit_a, run_a, 'integration-cross-url', 'integration', 'page', 'notice', 'passed', url_b, 'invalid result', 'cross-url');
    RAISE EXCEPTION 'cross-audit check result URL unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
      VALUES (audit_a, run_b, 'integration-cross-run', 'integration', 'site', 'notice', 'passed', NULL, 'invalid result', 'cross-run');
    RAISE EXCEPTION 'cross-audit check run unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  INSERT INTO health_scores (audit_id, check_run_id, scoring_version, coverage, applicable_weight, tested_weight)
    VALUES (audit_a, run_a, 'integration', 100, 10, 10);
  BEGIN
    INSERT INTO health_scores (audit_id, check_run_id, scoring_version, coverage, applicable_weight, tested_weight)
      VALUES (audit_a, run_b, 'integration', 100, 10, 10);
    RAISE EXCEPTION 'cross-audit health score check run unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  INSERT INTO url_discoveries (audit_id, url_id, source) VALUES (audit_a, url_a, 'internal_link');
  BEGIN
    INSERT INTO url_discoveries (audit_id, url_id, source) VALUES (audit_a, url_b, 'internal_link');
    RAISE EXCEPTION 'cross-audit URL discovery unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO url_discoveries (audit_id, url_id, source) VALUES (audit_a, url_a, 'internal_link');
    RAISE EXCEPTION 'duplicate URL discovery source unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO sitemap_entries (audit_id, sitemap_url, raw_url, url_id)
      VALUES (audit_a, 'https://a.example/sitemap.xml', 'https://b.example/', url_b);
    RAISE EXCEPTION 'cross-audit sitemap entry unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  INSERT INTO page_snapshots (audit_id, url_id) VALUES (audit_a, url_a);
  BEGIN
    INSERT INTO page_snapshots (audit_id, url_id) VALUES (audit_a, url_b);
    RAISE EXCEPTION 'cross-audit page snapshot unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  -- A referenced URL cannot be deleted until optional references are nulled.
  BEGIN
    DELETE FROM urls WHERE id = url_target;
    RAISE EXCEPTION 'referenced URL unexpectedly deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  UPDATE links SET target_url_id = NULL WHERE audit_id = audit_a AND target_url_id = url_target;
  UPDATE sitemap_entries SET url_id = NULL WHERE audit_id = audit_a AND url_id = url_target;
  UPDATE check_results SET url_id = NULL WHERE audit_id = audit_a AND url_id = url_target;
  DELETE FROM urls WHERE id = url_target;
  IF NOT EXISTS (SELECT 1 FROM links WHERE audit_id = audit_a AND target_url = 'https://a.example/target' AND target_url_id IS NULL) THEN
    RAISE EXCEPTION 'link evidence was not preserved after target URL deletion';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sitemap_entries WHERE audit_id = audit_a AND raw_url = 'https://a.example/target' AND url_id IS NULL) THEN
    RAISE EXCEPTION 'sitemap evidence was not preserved after target URL deletion';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM check_results WHERE audit_id = audit_a AND fingerprint = 'target-evidence' AND url_id IS NULL) THEN
    RAISE EXCEPTION 'check result evidence was not preserved after URL deletion';
  END IF;

  BEGIN
    INSERT INTO page_snapshots (audit_id, url_id) VALUES (audit_a, url_a);
    RAISE EXCEPTION 'duplicate page snapshot unexpectedly accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END $$;
