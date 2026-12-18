import { isIP } from 'node:net';

export type CrawlTargetValidation =
  | { ok: true; url: string; hostname: string; requiresDnsResolution: boolean }
  | { ok: false; reason: string };

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.test',
  '.invalid',
  '.example',
  '.home.arpa',
] as const;

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'host.docker.internal',
  'gateway.docker.internal',
]);

// Non-global, private, loopback, link-local, documentation, benchmarking,
// multicast, and reserved IPv4 ranges. This intentionally errs on the safe side.
const BLOCKED_IPV4_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0586300, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 4],
  [0xf0000000, 4],
];

function ipv4ToNumber(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;

  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

function inIpv4Range(address: number, network: number, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((address & mask) >>> 0) === ((network & mask) >>> 0);
}

function numberToIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

function isPublicIpv4(address: string): boolean {
  const numeric = ipv4ToNumber(address);
  if (numeric === null) return false;
  return !BLOCKED_IPV4_RANGES.some(([network, prefix]) => inIpv4Range(numeric, network, prefix));
}

function ipv6ToBigInt(input: string): bigint | null {
  let address = input.toLowerCase();

  if (address.includes('.')) {
    const lastColon = address.lastIndexOf(':');
    if (lastColon < 0) return null;
    const ipv4 = ipv4ToNumber(address.slice(lastColon + 1));
    if (ipv4 === null) return null;
    const high = ((ipv4 >>> 16) & 0xffff).toString(16);
    const low = (ipv4 & 0xffff).toString(16);
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
  }

  if ((address.match(/::/g) ?? []).length > 1) return null;
  const halves = address.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;

  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;

  return groups.reduce((value, group) => (value << 16n) | BigInt(`0x${group}`), 0n);
}

function isPublicIpv6(input: string): boolean {
  const address = input.replace(/^\[|\]$/g, '');
  const value = ipv6ToBigInt(address);
  if (value === null) return false;

  // IPv4-mapped IPv6 (::ffff:a.b.c.d) inherits the IPv4 policy.
  if ((value >> 32n) === 0xffffn) {
    return isPublicIpv4(numberToIpv4(Number(value & 0xffffffffn)));
  }

  // Only global-unicast 2000::/3 is considered routable here.
  if ((value >> 125n) !== 1n) return false;

  // Exclude special-purpose and transition/documentation ranges.
  if ((value >> 96n) === 0x20010db8n) return false; // 2001:db8::/32
  const special2001Prefix = 0x20010000000000000000000000000000n;
  if ((value >> 105n) === (special2001Prefix >> 105n)) return false; // 2001::/23
  if ((value >> 112n) === 0x2002n) return false; // 2002::/16 (6to4)

  // IANA reserves these unallocated portions of 2000::/3 for future use.
  const reservedGlobalUnicastRanges: ReadonlyArray<readonly [bigint, number]> = [
    [0x2d000000000000000000000000000000n, 8], // 2d00::/8
    [0x2e000000000000000000000000000000n, 7], // 2e00::/7
    [0x30000000000000000000000000000000n, 5], // 3000::/5
    [0x38000000000000000000000000000000n, 6], // 3800::/6
    [0x3c000000000000000000000000000000n, 7], // 3c00::/7
    [0x3e000000000000000000000000000000n, 8], // 3e00::/8
    [0x3f000000000000000000000000000000n, 8], // 3f00::/8 (includes 3fff::/20 documentation)
  ];
  for (const [network, prefix] of reservedGlobalUnicastRanges) {
    const shift = 128n - BigInt(prefix);
    if ((value >> shift) === (network >> shift)) return false;
  }

  return true;
}

/**
 * Validates URL syntax and rejects obvious non-public targets before a request.
 * DNS names still require resolution and connection pinning by the HTTP Fetcher.
 */
export function validateCrawlTargetUrl(input: string): CrawlTargetValidation {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, reason: 'unsupported_protocol' };
  }
  if (url.username || url.password) {
    return { ok: false, reason: 'url_credentials_not_allowed' };
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!hostname) return { ok: false, reason: 'missing_hostname' };

  if (BLOCKED_EXACT_HOSTS.has(hostname) || BLOCKED_HOST_SUFFIXES.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix))) {
    return { ok: false, reason: 'non_public_hostname' };
  }

  const ipVersion = isIP(hostname);
  if (ipVersion === 4 && !isPublicIpv4(hostname)) {
    return { ok: false, reason: 'non_public_ip' };
  }
  if (ipVersion === 6 && !isPublicIpv6(hostname)) {
    return { ok: false, reason: 'non_public_ip' };
  }

  return {
    ok: true,
    url: url.toString(),
    hostname,
    requiresDnsResolution: ipVersion === 0,
  };
}

/**
 * Validates every DNS answer. The Fetcher must connect to one of these validated
 * addresses directly (pinning the lookup); validating DNS and then resolving
 * again in the HTTP client leaves a DNS-rebinding/TOCTOU vulnerability.
 */
export function validateResolvedAddresses(addresses: readonly string[]): { ok: true } | { ok: false; reason: string } {
  if (addresses.length === 0) return { ok: false, reason: 'dns_no_addresses' };

  for (const address of addresses) {
    const version = isIP(address);
    if (version === 4 && !isPublicIpv4(address)) return { ok: false, reason: 'dns_resolved_non_public_ip' };
    if (version === 6 && !isPublicIpv6(address)) return { ok: false, reason: 'dns_resolved_non_public_ip' };
    if (version === 0) return { ok: false, reason: 'dns_returned_invalid_address' };
  }

  return { ok: true };
}
