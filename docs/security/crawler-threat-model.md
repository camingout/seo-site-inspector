# Crawler security baseline

The crawler accepts URLs from users, sitemaps, and page links. Treat every URL and every remote response as untrusted input.

## Required protections before enabling crawling

- Allow only supported HTTP and HTTPS schemes.
- Reject localhost, loopback, link-local, private, multicast, reserved, and cloud metadata IP ranges.
- Resolve DNS before connecting and validate every resolved address; defend against DNS rebinding.
- Revalidate every redirect destination and enforce a small redirect limit.
- Restrict crawl scope to the approved host and explicitly allowed subdomains.
- Apply connection, response, and total-operation timeouts.
- Enforce response byte limits before buffering large bodies.
- Parse XML with external entities and DTD processing disabled.
- Validate content type before parsing HTML or XML.
- Limit concurrency, page count, crawl depth, and retry attempts.
- Never execute page JavaScript or submit forms in v1.
- Do not crawl external links by default.
- Avoid logging credentials, cookies, full secret-bearing URLs, or response bodies.

These controls are implementation gates, not optional SEO checks. Do not expose a public crawl endpoint until they are covered by tests.
