import { isWithinCrawlScope } from './url-scope.js';
import { validateCrawlTargetUrl } from './target-validation.js';

export type RedirectTargetValidation =
  | { ok: true; url: string; hostname: string; requiresDnsResolution: boolean }
  | { ok: false; reason: string };

/**
 * Resolves and validates a redirect before following it. Every redirect must
 * remain inside the original crawl scope and pass the same SSRF URL checks.
 */
export function validateRedirectTarget(
  location: string,
  currentUrl: string,
  startUrl: string,
  includeSubdomains = false,
  allowOutOfScope = false,
): RedirectTargetValidation {
  let resolved: URL;
  let current: URL;

  try {
    current = new URL(currentUrl);
    resolved = new URL(location, current);
  } catch {
    return { ok: false, reason: 'invalid_redirect' };
  }

  const target = validateCrawlTargetUrl(resolved.toString());
  if (!target.ok) return target;

  if (current.protocol === 'https:' && resolved.protocol === 'http:') {
    return { ok: false, reason: 'https_downgrade' };
  }

  if (!allowOutOfScope && !isWithinCrawlScope(target.url, startUrl, includeSubdomains, true)) {
    return { ok: false, reason: 'redirect_outside_crawl_scope' };
  }

  return target;
}
