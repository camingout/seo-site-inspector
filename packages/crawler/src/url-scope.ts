/**
 * Enforces the crawler's origin boundary. Subdomain inclusion is explicit;
 * suffix lookalikes (for example, example.com.attacker.test) never match.
 */
export function isWithinCrawlScope(
  candidate: string,
  startUrl: string,
  includeSubdomains = false,
): boolean {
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

  const candidateHost = candidateUrl.hostname.toLowerCase().replace(/\\.$/, '');
  const startHost = start.hostname.toLowerCase().replace(/\\.$/, '');
  const hostMatches = candidateHost === startHost
    || (includeSubdomains && candidateHost.endsWith(`.${startHost}`));

  return hostMatches && candidateUrl.port === start.port;
}
