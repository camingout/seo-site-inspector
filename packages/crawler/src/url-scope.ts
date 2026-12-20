import { isIP } from 'node:net';

/**
 * Enforces the crawler's host and port boundary. Subdomain inclusion is
 * explicit; suffix lookalikes (example.com.attacker.test) never match.
 */
export function isWithinCrawlScope(
  candidate: string,
  startUrl: string,
  includeSubdomains = false,
  allowHttpToHttpsUpgrade = false,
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

  const candidateHost = candidateUrl.hostname.toLowerCase().replace(/\.$/, '');
  const startHost = start.hostname.toLowerCase().replace(/\.$/, '');
  const candidateIp = isIP(candidateHost.replace(/^\[|\]$/g, '')) !== 0;
  const startIp = isIP(startHost.replace(/^\[|\]$/g, '')) !== 0;
  const hostMatches = candidateHost === startHost
    || (includeSubdomains && !startIp && !candidateIp && candidateHost.endsWith(`.${startHost}`));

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
