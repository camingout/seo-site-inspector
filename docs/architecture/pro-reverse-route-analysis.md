# Pro — Reverse Route Analysis

## Product contract

Pro starts from one terminal URL supplied by the user. It reconstructs and verifies the page's place in the site hierarchy, then audits the relationships among the discovered pages and their language alternatives.

Pro is a separate audit mode. It does not change Express, Full Audit, or Template Deep Audit candidate selection.

## Evidence model

Every relationship keeps its provenance. The engine must never collapse a hypothesis into a confirmed relationship.

1. **Breadcrumbs** are the primary declared hierarchy. Accept JSON-LD BreadcrumbList, Microdata, RDFa, and clearly identified visible HTML breadcrumb navigation.
2. **URL path hierarchy** is an independent structural hint. Generate possible parent paths by removing one path segment at a time. These are candidates only; a path segment does not prove that a parent page exists or that it is the canonical parent.
3. **Internal links** are corroborating navigation evidence. A link from a parent to a child supports the relationship. Missing a link in a bounded or paginated extraction is not, by itself, proof that the relationship is broken.
4. **hreflang** identifies language alternatives, not parent/child relationships. Never manufacture translated URLs by replacing path segments or prefixes.
5. **HTTP, redirects, canonical, robots/indexability, page-role signals, and HTML facts** are checked on each fetched page and retained as page-level evidence.

## Mandatory preflight (before reverse discovery)

Pro must not start breadcrumb parsing or route expansion until preflight succeeds.

1. Parse and validate the user-supplied URL as HTTP(S), reject credentials, malformed hosts, unsupported ports, and unsafe targets.
2. Derive the site root from the submitted hostname (scheme + host, path `/`). Do not treat the submitted deep path as the site root.
3. Run the root-version check across the HTTP/HTTPS and apex/www variants using the existing safe crawler transport and redirect validation. Record every tested variant, HTTP status, full redirect chain, and final URL.
4. Resolve the primary site origin from the observed redirects. Multiple variants that converge to the same final HTTPS origin are one canonical host choice. If independent apex and www variants both return 200 without converging, stop and report the ambiguous host configuration rather than choosing one. If redirects loop, exceed limits, or fail transport validation, stop with the corresponding diagnostic.
5. Rebuild the submitted terminal path on the resolved primary origin, preserving its path and query but dropping its fragment. Fetch that exact URL and require HTTP 200 before any route analysis. A 3xx is followed by the safe transport; the final response must be 200. A 404, 403, 5xx, non-HTML response, timeout, or transport error stops the run with a clear preflight result. Do not silently replace a missing terminal page with the root page.
6. Use the terminal fetch's final URL as the route leaf and page-analysis source. Retain the original submitted URL and all redirects for diagnostics.

Preflight output is part of the Pro report: submitted URL, derived root, tested root variants, chosen primary origin, redirect chains, normalized terminal URL, final status, and a stop reason when unsuccessful. This stage is mandatory even if the input URL itself appears to return 200; the site-root host configuration must still be checked.

## Reverse discovery flow

1. After preflight succeeds, parse the terminal page once and extract breadcrumbs, URL facts, hreflang, canonical, links, metadata, structured data, and semantic/page-role signals.
2. Build the declared breadcrumb chain in its published order (homepage to immediate parent). Keep the terminal page separate as the leaf.
3. Independently derive URL-path parent candidates from the resolved primary origin, nearest parent first. Do not append these to the declared route unless corroborated by breadcrumb evidence or later verification.
4. Union and deduplicate fetch candidates while preserving every evidence source.
5. Fetch in-scope parent candidates and verify HTTP status, redirects, canonical identity, indexability, page role, and parent-to-child links.
6. For every fetched route page, discover hreflang targets and inspect their pages. Build parallel language branches from actual alternate declarations; do not infer localized slugs.
7. Compare the declared breadcrumb route, URL hierarchy, internal links, canonical relationships, and language branches. Report agreement, conflict, missing evidence, and unverified candidates separately.

## Missing breadcrumbs

If no supported breadcrumb trail is found:
- set breadcrumb discovery to `not_found`;
- keep the declared route empty except for the terminal page;
- show URL-derived parents as unverified candidates, never as a reconstructed route;
- continue safe page and hreflang analysis where possible;
- explain that the hierarchy was not detected and offer concrete next steps (inspect internal navigation, retry other supported markup, or let the user provide parent URLs).

If breadcrumbs stop before the homepage, report a partial declared route. Do not silently fill the gap with URL segments.

## Relationship checks

For each route edge, retain:
- source page and target page;
- relation kind (breadcrumb parent, URL-path candidate, internal link, canonical, or language alternate);
- source/provenance and observed position/label where available;
- verification status (declared, candidate, verified, conflict, unavailable, or not observed);
- HTTP/final URL/canonical/indexability facts for both endpoints.

Canonical-to-another-page is not automatically an error. Assess the target's HTTP response, redirect destination, indexability, and relationship context. A canonical target that resolves through a redirect or fails is a separate diagnostic.

## Scope and safety

- Use existing crawler URL normalization, apex/www scope rules, DNS/IP validation, redirect validation, timeouts, cancellation, and response-size limits for preflight and all subsequent fetches.
- Do not fetch arbitrary subdomains or external breadcrumb targets as part of the route. A cross-domain hreflang target is an explicit language declaration and may be inspected as a separate safely validated origin.
- Bound total page fetches, redirects, DOM parsing, and language expansion. Exact Pro budgets are a separate product decision and must be visible in the report.
- Deduplicate normalized URLs and stop cycles.
- Respect robots policy and nofollow signals according to the existing crawler contract.
- Persist no new production data and create no database migration until the Pro execution lifecycle and report contract are approved.

## Reuse boundaries

Reuse the crawler transport/parser, page checks, relationship checks, and report primitives. Pro owns route reconstruction, evidence provenance, bounded route expansion, cross-page relationship evaluation, and its own report model.

Breadcrumb extraction is a page-analysis capability. It must not become a dependency of Template Deep Audit's initial candidate-selection algorithm.
