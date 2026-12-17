const TRACKING_PARAMS = /^(utm_[a-z0-9_]+|gclid|fbclid)$/i;

export interface NormalizeUrlOptions {
  /** Remove common tracking parameters. Disabled by default to preserve URL identity. */
  removeTrackingParams?: boolean;
}

export function normalizeUrl(input: string, options: NormalizeUrlOptions = {}): string {
  const url = new URL(input);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError('Only HTTP and HTTPS URLs can be crawled.');
  }

  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80')) {
    url.port = '';
  }

  if (options.removeTrackingParams) {
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) url.searchParams.delete(key);
    }
  }

  url.searchParams.sort();
  return url.toString();
}
