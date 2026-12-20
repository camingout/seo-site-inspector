export interface RobotsRule {
  type: 'allow' | 'disallow';
  path: string;
  line: number;
}

export interface RobotsGroup {
  userAgents: string[];
  rules: RobotsRule[];
  crawlDelay?: number;
}

export interface ParsedRobotsTxt {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export interface RobotsDecision {
  allowed: boolean;
  matchedRule: string | null;
  matchedAgent: string | null;
  crawlDelay?: number;
}

function stripComment(line: string): string {
  return line.split('#', 1)[0]?.trim() ?? '';
}

function parseDirective(line: string): { name: string; value: string } | null {
  const separator = line.indexOf(':');
  if (separator < 0) return null;
  return {
    name: line.slice(0, separator).trim().toLowerCase(),
    value: line.slice(separator + 1).trim(),
  };
}

function compileRobotsPattern(pattern: string): RegExp | null {
  if (!pattern) return null;
  const anchored = pattern.endsWith('$');
  const source = (anchored ? pattern.slice(0, -1) : pattern)
    .split('*')
    .map((part) => part.replace(/[|\\{}()[\]^$+?.]/g, '\\$&'))
    .join('.*');
  try {
    return new RegExp('^' + source + (anchored ? '$' : ''));
  } catch {
    return null;
  }
}

function normalizePercentEncoding(value: string): string {
  return value.replace(/%([0-9a-f]{2})/gi, (encoded, hex: string) => {
    const octet = Number.parseInt(hex, 16);
    const character = String.fromCharCode(octet);
    return /^[a-z0-9._~-]$/i.test(character) ? character : encoded.toUpperCase();
  });
}

function normalizeRobotsPattern(value: string): string | null {
  try {
    return value.replace(/[^\x00-\x7F]/gu, (character) => encodeURIComponent(character));
  } catch {
    return null;
  }
}

function patternOctetLength(pattern: string): number {
  return Buffer.byteLength(pattern.replace(/%[0-9a-f]{2}/gi, 'x').replace(/\*|\$$/g, ''), 'utf8');
}

function pathForUrl(input: string): string {
  const url = new URL(input);
  return normalizePercentEncoding((url.pathname || '/') + url.search);
}

/** Parses robots.txt directives without performing network requests. */
export function parseRobotsTxt(input: string): ParsedRobotsTxt {
  const text = input.replace(/^\uFEFF/, '');
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let hasGroupDirective = false;

  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = stripComment(rawLine);
    if (!line) continue;
    const directive = parseDirective(line);
    if (!directive) continue;
    const { name, value } = directive;

    if (name === 'sitemap') {
      try {
        const sitemap = new URL(value);
        if ((sitemap.protocol === 'http:' || sitemap.protocol === 'https:') && !sitemaps.includes(sitemap.toString())) {
          sitemaps.push(sitemap.toString());
        }
      } catch {
        // Invalid Sitemap declarations are ignored; callers can record diagnostics separately.
      }
      continue;
    }

    if (name === 'user-agent') {
      if (!value) continue;
      if (!current || hasGroupDirective) {
        current = { userAgents: [], rules: [] };
        groups.push(current);
        hasGroupDirective = false;
      }
      current.userAgents.push(value.toLowerCase());
      continue;
    }

    if (!current) continue;
    if (name === 'allow' || name === 'disallow') {
      if (!value) continue;
      current.rules.push({ type: name, path: value, line: index + 1 });
      hasGroupDirective = true;
    } else if (name === 'crawl-delay') {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) {
        current.crawlDelay = delay;
        hasGroupDirective = true;
      }
    } else if (value) {
      hasGroupDirective = true;
    }
  }

  return { groups, sitemaps };
}

/** Combines all matching user-agent groups. Longest rule wins; Allow wins ties. */
export function evaluateRobotsAccess(
  robots: ParsedRobotsTxt,
  url: string,
  userAgent = 'SEO-Site-Inspector',
): RobotsDecision {
  let path: string;
  try {
    path = pathForUrl(url);
  } catch {
    return { allowed: false, matchedRule: null, matchedAgent: null };
  }

  const token = userAgent.toLowerCase().trim();
  const matchingAgents = robots.groups.flatMap((group) =>
    group.userAgents.filter((candidate) =>
      candidate !== '*' && candidate.length > 0 && token.includes(candidate),
    ),
  );
  const mostSpecificAgent = matchingAgents.reduce<string | null>(
    (best, candidate) => best === null || candidate.length > best.length ? candidate : best,
    null,
  );
  // RFC 9309 selects the most-specific product token, then combines groups
  // that declare that same token. Broader partial matches must not override it.
  const selected = mostSpecificAgent !== null
    ? robots.groups
      .filter((group) => group.userAgents.includes(mostSpecificAgent))
      .map((group) => ({ group, agent: mostSpecificAgent }))
    : robots.groups
      .filter((group) => group.userAgents.includes('*'))
      .map((group) => ({ group, agent: '*' }));

  const rules = selected.flatMap(({ group }) => group.rules);
  const matches = rules.flatMap((rule) => {
    const pattern = normalizeRobotsPattern(rule.path);
    if (pattern === null) return [];
    const regex = compileRobotsPattern(pattern);
    if (!regex?.test(path)) return [];
    return [{ rule, specificity: patternOctetLength(pattern) }];
  }).sort((a, b) => {
    if (a.specificity !== b.specificity) return b.specificity - a.specificity;
    if (a.rule.type !== b.rule.type) return a.rule.type === 'allow' ? -1 : 1;
    return a.rule.line - b.rule.line;
  });

  const winner = matches[0];
  const crawlDelay = selected
    .map(({ group }) => group.crawlDelay)
    .filter((value): value is number => value !== undefined)
    .reduce<number | undefined>((max, value) => max === undefined ? value : Math.max(max, value), undefined);

  return {
    allowed: winner ? winner.rule.type === 'allow' : true,
    matchedRule: winner ? (winner.rule.type === 'allow' ? 'Allow: ' : 'Disallow: ') + winner.rule.path : null,
    matchedAgent: selected[0]?.agent ?? null,
    ...(crawlDelay === undefined ? {} : { crawlDelay }),
  };
}
