-- Runs against a disposable PostgreSQL database after applying Drizzle migrations.
-- Every negative case must be rejected by PostgreSQL itself.
DO $$
DECLARE
  project_id uuid;
  audit_a uuid;
  audit_b uuid;
  url_a uuid;
  url_b uuid;
  run_a uuid;
BEGIN
  INSERT INTO projects (name, domain) VALUES ('integration-a', 'a.example') RETURNING id INTO project_id;
  INSERT INTO audits (project_id, start_url) VALUES (project_id, 'https://a.example') RETURNING id INTO audit_a;
  INSERT INTO audits (project_id, start_url) VALUES (project_id, 'https://b.example') RETURNING id INTO audit_b;

  INSERT INTO urls (audit_id, original_url, normalized_url)
    VALUES (audit_a, 'https://a.example/', 'https://a.example/') RETURNING id INTO url_a;
  INSERT INTO urls (audit_id, original_url, normalized_url)
    VALUES (audit_b, 'https://b.example/', 'https://b.example/') RETURNING id INTO url_b;

  INSERT INTO check_runs (audit_id, checks_version) VALUES (audit_a, 'integration') RETURNING id INTO run_a;

  -- Valid same-audit link and site-level check result (nullable url_id).
  INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
    VALUES (audit_a, url_a, url_a, 'https://a.example/', '/', 'anchor', 0, 'internal');
  INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
    VALUES (audit_a, run_a, 'integration', 'integration', 'site', 'notice', 'passed', NULL, 'site result', 'site-result');

  -- A link cannot point to another audit's URL, even if its UUID exists.
  BEGIN
    INSERT INTO links (audit_id, source_url_id, target_url_id, target_url, href, link_kind, occurrence_index, link_type)
      VALUES (audit_a, url_a, url_b, 'https://b.example/', 'https://b.example/', 'anchor', 1, 'internal');
    RAISE EXCEPTION 'cross-audit link target unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- Check results cannot attach to another audit's URL.
  BEGIN
    INSERT INTO check_results (audit_id, check_run_id, check_id, category, scope, severity, status, url_id, message, fingerprint)
      VALUES (audit_a, run_a, 'integration-cross-url', 'integration', 'page', 'notice', 'passed', url_b, 'invalid result', 'cross-url');
    RAISE EXCEPTION 'cross-audit check result URL unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  BEGIN
    INSERT INTO url_discoveries (audit_id, url_id, source) VALUES (audit_a, url_b, 'internal_link');
    RAISE EXCEPTION 'cross-audit URL discovery unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO sitemap_entries (audit_id, sitemap_url, raw_url, url_id)
      VALUES (audit_a, 'https://a.example/sitemap.xml', 'https://b.example/', url_b);
    RAISE EXCEPTION 'cross-audit sitemap entry unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  BEGIN
    INSERT INTO page_snapshots (audit_id, url_id) VALUES (audit_a, url_b);
    RAISE EXCEPTION 'cross-audit page snapshot unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
END $$;
