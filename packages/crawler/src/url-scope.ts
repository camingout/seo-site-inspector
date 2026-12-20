/**
 * Enforces the crawler's host and port boundary.
 * The apex host and its www variant are one site; other subdomains are excluded.
 */
export function isWithinCrawlScope(
  candidate: string,
  startUrl: string,
  includeSubdomains = false,
  allowHttpToHttpsUpgrade = false,
): boolean {
  // Kept in the signature for compatibility with persisted crawl options.
  // V1 deliberately does not expand scope to arbitrary subdomains.
  void includeSubdomains;

  let candidateUrl: URL;
  let start: URL;
  try {
    candidateUrl = new URL(candidate);
    start = new URL(startUrl);
  } catch {
    return false;
  }

  if (!['http:', 'https:'].includes(candidateUrl.protocol)) return false;
  if (!['http:', 'https:'].includes(start.protocol)) return false;

  const normalizeSiteHost = (host: string): string =>
    host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  const hostMatches = normalizeSiteHost(candidateUrl.hostname) === normalizeSiteHost(start.hostname);

  const effectivePort = (url: URL): string =>
    url.port || (url.protocol === 'https:' ? '443' : '80');

  const portsMatch = effectivePort(candidateUrl) === effectivePort(start);
  const isDefaultPortUpgrade = allowHttpToHttpsUpgrade
    && start.protocol === 'http:'
    && candidateUrl.protocol === 'https:'
    && start.port === ''
    && candidateUrl.port === '';

  return hostMatches && (portsMatch || isDefaultPortUpgrade);
}
