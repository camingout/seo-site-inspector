import { describe, expect, it } from 'vitest';
import { evaluateRobotsAccess, parseRobotsTxt } from './robots-parser.js';

describe('parseRobotsTxt', () => {
  it('parses groups, comments, BOM and absolute sitemap directives', () => {
    const input = '\uFEFF' + [
      'User-agent: *',
      'Disallow: /private # hidden',
      'Sitemap: https://example.com/sitemap.xml',
      'Sitemap: https://example.com/sitemap.xml',
      'Sitemap: javascript:alert(1)',
      '',
      'User-agent: SEO-Site-Inspector',
      'Allow: /private/public',
      'Crawl-delay: 2.5',
    ].join('\n');
    const parsed = parseRobotsTxt(input);
    expect(parsed.groups).toHaveLength(2);
    expect(parsed.groups[0]?.rules[0]?.path).toBe('/private');
    expect(parsed.sitemaps).toEqual(['https://example.com/sitemap.xml']);
    expect(parsed.groups[1]?.crawlDelay).toBe(2.5);
  });

  it('selects the most specific user-agent group', () => {
    const parsed = parseRobotsTxt([
      'User-agent: *',
      'Disallow: /',
      '',
      'User-agent: SEO',
      'Disallow: /private',
      '',
      'User-agent: SEO-Site-Inspector',
      'Allow: /private/open',
    ].join('\n'));
    const decision = evaluateRobotsAccess(parsed, 'https://example.com/private/secret');
    expect(decision.matchedAgent).toBe('seo-site-inspector');
    expect(decision.allowed).toBe(true);
  });

  it('uses the longest matching path and prefers Allow on equal length', () => {
    const parsed = parseRobotsTxt([
      'User-agent: *',
      'Disallow: /folder',
      'Allow: /folder/public',
      'Disallow: /folder/public',
      'Disallow: /files/*.pdf$',
      'Allow: /files/public.pdf',
    ].join('\n'));
    expect(evaluateRobotsAccess(parsed, 'https://example.com/folder/private').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/folder/public').allowed).toBe(true);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/files/report.pdf').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/files/public.pdf').allowed).toBe(true);
  });

  it('allows URLs when no group or rule matches', () => {
    const parsed = parseRobotsTxt('User-agent: otherbot\nDisallow: /');
    expect(evaluateRobotsAccess(parsed, 'https://example.com/anything').allowed).toBe(true);
    expect(evaluateRobotsAccess(parseRobotsTxt(''), 'https://example.com/')).toEqual({
      allowed: true, matchedRule: null, matchedAgent: null,
    });
  });

  it('decodes percent-encoded unreserved ASCII octets before matching', () => {
    const parsed = parseRobotsTxt('User-agent: *\\nDisallow: /foo/bar/baz
    const parsed = parseRobotsTxt('User-agent: *\nDisallow: /*?preview=1$');
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=1').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=0').allowed).toBe(true);
  });
});
);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/foo/%62%61%7A').allowed).toBe(false);
  });

  it('keeps percent-encoded reserved characters encoded during matching', () => {
    const parsed = parseRobotsTxt('User-agent: *\\nDisallow: /foo/bar/baz
    const parsed = parseRobotsTxt('User-agent: *\nDisallow: /*?preview=1$');
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=1').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=0').allowed).toBe(true);
  });
});
);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/foo/bar%2fbaz').allowed).toBe(true);
    const encodedRule = parseRobotsTxt('User-agent: *\\nDisallow: /foo/bar%2Fbaz
    const parsed = parseRobotsTxt('User-agent: *\nDisallow: /*?preview=1$');
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=1').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=0').allowed).toBe(true);
  });
});
);
    expect(evaluateRobotsAccess(encodedRule, 'https://example.com/foo/bar%2fbaz').allowed).toBe(false);
  });

  it('matches URL query strings as part of the path', () => {
    const parsed = parseRobotsTxt('User-agent: *\nDisallow: /*?preview=1$');
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=1').allowed).toBe(false);
    expect(evaluateRobotsAccess(parsed, 'https://example.com/page?preview=0').allowed).toBe(true);
  });
});
