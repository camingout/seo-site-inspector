# Google Search Console integration design

## Status

Partially implemented, with OAuth and production authorization intentionally deferred. The repository now contains a server-side URL Inspection client, deterministic property-bounded sampling (maximum 50 URLs per audit), sequential batch execution, cautious mapping into the separate Google Presence diagnostic, and report evidence rendering. The initial private, single-user version continues to run without authentication; GSC checks remain `inconclusive` until the user explicitly enables Google OAuth and grants access to a property.

Not implemented: OAuth/property discovery, secure token lifecycle, persistent quota reservations/accounting, successful-result cache, and resumable scheduling. The 100-per-property/day application budget below is a design target only; it is not currently enforced. This document does not authorize adding credentials, changing the sign-in model, or connecting a production account.

## Purpose and boundaries

Use the Search Console URL Inspection API to add evidence about Google's indexed view of a small, selected sample of the audited site's URLs.

- This is a separate diagnostic signal, not a technical SEO check and never part of the Health Score.
- The API reports information about the version in Google's index. It does not perform a live URL test and does not prove that the current page is indexable.
- A URL in a sitemap, an HTTP 200 response, or a successful crawl is not evidence that Google indexed it.
- Never inspect arbitrary third-party URLs. The authenticated Google account must have access to the selected Search Console property, and every inspected URL must belong to that exact property.
- No request-indexing action is in scope.

## Authorization and property discovery

When OAuth is explicitly approved:

1. Request the least-privilege scope `https://www.googleapis.com/auth/webmasters.readonly`.
2. Use the authenticated user's Search Console site list to discover properties and permission levels; do not guess a property URL from the crawl URL.
3. Let the user select an exact property returned by Google. Preserve its exact `siteUrl` value:
   - URL-prefix property, including its trailing slash.
   - Domain property in Google's `sc-domain:example.com` form.
4. Before each inspection, verify that the inspection URL is within the selected property. If no matching property is available, keep the signal `inconclusive`; do not fall back to public-web checks.
5. Apply the planned account allowlist when Google OAuth is introduced. Do not create a general multi-user account system.

Tokens must be handled server-side only. Do not expose access or refresh tokens to browser code, reports, logs, or client-visible errors. Token persistence/encryption and refresh-token lifecycle must be designed alongside the approved OAuth implementation; do not put long-lived tokens in ordinary environment variables or JSON reports.

## Inspection endpoint and interpretation

Use `POST https://searchconsole.googleapis.com/v1/urlInspection/index:inspect` with:

- `inspectionUrl`: fully qualified URL from this audit.
- `siteUrl`: exact property identifier returned by Google.
- `languageCode`: `uk-UA` for localized messages where supported.

Retain a bounded, normalized subset of the response as evidence, including the index verdict/coverage state, last crawl time when present, Google-selected canonical and user-declared canonical when present, and referring sitemap information when present. Preserve the raw Google state values for traceability, but do not persist unnecessary personal/account data.

Interpretation rules:

- Distinguish indexed, not indexed, and unknown/not inspected states. A missing result is not an indexed verdict.
- An URL reported as unknown to Google means Google has no known indexed record for that URL at inspection time; it does not establish a site-wide deindexation.
- Compare Google's selected canonical with the page's declared canonical only when both are available.
- Do not call an API result a live indexability test.
- Show checked URL count, successful response count, indexed count, sample-selection method, timestamp, selected property, and evidence URLs in the diagnostic report.
- Partial API failures or skipped URLs must remain visible; never silently turn them into non-indexed results.

## Sampling, quotas, and caching

The API is one request per URL. Google's published URL Inspection limits currently specify 2,000 requests per property per day and 600 per minute; these limits can change and are shared with other tools using the same property.

For the first implementation:

- Keep a conservative application-level ceiling of 50 inspected URLs per audit and 100 new inspections per property per rolling day. These are product safeguards, not Google's quota values.
- Prioritize the homepage, then a deterministic spread across sitemap URLs and crawled internal URLs; include important landing pages when the user explicitly marks them.
- Avoid spending quota on duplicate normalized URLs or URLs outside the selected property.
- Cache successful inspections for at least 7 days; do not re-inspect unchanged URLs during that window unless the user explicitly requests a refresh.
- Track local requests by property and day. Stop before the application budget is exceeded; do not assume that the application can see quota consumed by other tools.
- Treat quota/rate-limit responses as a stop condition for the current run. Do not retry in a tight loop.
- Make sample size and skipped count explicit. If quota or credentials are unavailable, keep the signal `inconclusive` or `unavailable` with a reason.

The initial product limits (50 per audit / 100 per property per day) should be configurable in server-side code and reviewed against current official quotas before implementation.

## Failure and privacy behavior

- Missing OAuth configuration, no selected property, insufficient property permissions, or absent consent: `inconclusive`.
- Temporary Google API/network failure: `unavailable`, with a safe user-facing explanation.
- Quota exhaustion: stop the batch and report partial coverage; do not classify uninspected URLs.
- Never include access tokens, refresh tokens, authorization headers, or raw OAuth errors in logs.
- Do not add database tables or production secrets as part of this design-only change.

## Remaining implementation sequence (after explicit OAuth approval)

1. Add property discovery and explicit property selection to the private single-user flow.
2. Add a quota-aware, concurrency-safe reservation service with persistent per-property accounting; do not rely on in-memory counters for a daily limit.
3. Add successful-result caching and resumable scheduling, with explicit refresh behavior.
4. Complete the authorized flow and secure server-side token lifecycle.
5. Add UI for connection state and selected property; retain the existing sample coverage, timestamp, and inspection evidence.
6. Validate CI before any deployment or production integration.

## Official references

- [URL Inspection API method](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect)
- [Search Console API authorization](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing)
- [Search Console API usage limits](https://developers.google.com/webmaster-tools/limits)
