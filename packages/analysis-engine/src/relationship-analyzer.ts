import { evaluateRobotsAccess, type RobotsFetchResult } from '@seo-inspector/crawler';
import { createUrlIdentityIndex, normalizeUrlIdentity } from './url-identity.js';
import type { CheckResult } from '@seo-inspector/checks-engine';

export interface RelationshipParsedPageSnapshot {
  canonical: string | null;
  hreflang: readonly { lang: string; href: string; resolvedUrl: string | null }[];
  htmlLang: string | null;
  metaRobots: string | null;
  links?: readonly {
    href: string;
    resolvedUrl: string | null;
    text: string;
    isInternal: boolean | null;
  }[];
  semanticStructure?: { metadataTraversalTruncated: boolean };
}

export interface RelationshipPageSnapshot {
  requestedUrl: string;
  finalUrl: string | null;
  status: number | null;
  contentType: string | null;
  xRobotsTag?: string | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
  parsed: RelationshipParsedPageSnapshot | null;
  error: string | null;
}

export interface AnalyzeUrlRelationshipsInput {
  startUrl: string;
  pages: readonly RelationshipPageSnapshot[];
  sitemapEntries: readonly {
    loc: string;
    sourceSitemap: string;
    alternates?: readonly { lang: string; href: string }[];
  }[];
  sitemapInventoryComplete?: boolean;
  robotsByOrigin?: Readonly<Record<string, RobotsFetchResult>>;
  userAgent?: string;
}

interface RedirectObservation {
  requestedUrl: string;
  finalUrl: string;
  chain: Array<{ from: string; to: string; status: number }>;
}

interface RelationshipReference {
  sourceUrl: string;
  signalType: 'canonical' | 'hreflang' | 'sitemap' | 'internal-link';
  declaredUrl: string;
  language?: string;
}

interface RedirectGroup {
  redirect: RedirectObservation;
  redirectedUrl: string;
  references: RelationshipReference[];
}

function normalized(value: string): string | null {
  return normalizeUrlIdentity(value);
}

/**
 * Correlates SEO URL declarations with redirect observations already collected
 * by the crawler. It deliberately does not fetch URLs or infer equivalence
 * from cosmetic path differences: an alias exists only when a redirect was
 * observed for that exact normalized URL.
 */
export function analyzeUrlRelationships(input: AnalyzeUrlRelationshipsInput): CheckResult[] {
  const urlIdentity = createUrlIdentityIndex(input.pages, []);
  const redirectsByAlias = new Map<string, RedirectObservation>();

  for (const page of input.pages) {
    if (!page.finalUrl || page.redirectChain.length === 0) continue;
    const observation: RedirectObservation = {
      requestedUrl: page.requestedUrl,
      finalUrl: page.finalUrl,
      chain: page.redirectChain.map((hop) => ({ from: hop.from, to: hop.to, status: hop.status })),
    };
    const aliases = new Set<string>([
      page.requestedUrl,
      ...page.redirectChain.flatMap((hop) => [hop.from, hop.to]),
    ]);
    for (const alias of aliases) {
      const key = urlIdentity.normalize(alias);
      if (key) redirectsByAlias.set(key, observation);
    }
  }

  const groups = new Map<string, RedirectGroup>();
  const addReference = (rawTarget: string, reference: RelationshipReference, baseUrl: string) => {
    const target = urlIdentity.resolve(rawTarget, baseUrl);
    if (!target) return;
    const redirect = redirectsByAlias.get(target);
    if (!redirect) return;
    const finalKey = normalized(redirect.finalUrl);
    if (!finalKey || finalKey === target) return;

    const rootCauseId = `redirect:${target}->${finalKey}`;
    const group = groups.get(rootCauseId) ?? { redirect, redirectedUrl: target, references: [] };
    const duplicate = group.references.some(
      (item) =>
        item.sourceUrl === reference.sourceUrl &&
        item.signalType === reference.signalType &&
        item.declaredUrl === reference.declaredUrl &&
        item.language === reference.language,
    );
    if (!duplicate) group.references.push(reference);
    groups.set(rootCauseId, group);
  };

  for (const page of input.pages) {
    if (!page.parsed) continue;
    const sourceUrl = page.finalUrl ?? page.requestedUrl;
    const baseUrl = page.finalUrl ?? page.requestedUrl;

    if (page.parsed.canonical) {
      addReference(
        page.parsed.canonical,
        {
          sourceUrl,
          signalType: 'canonical',
          declaredUrl: page.parsed.canonical,
        },
        baseUrl,
      );
    }

    for (const alternate of page.parsed.hreflang) {
      addReference(
        alternate.href,
        {
          sourceUrl,
          signalType: 'hreflang',
          declaredUrl: alternate.href,
          language: alternate.lang,
        },
        baseUrl,
      );
    }

    for (const link of page.parsed.links ?? []) {
      if (link.isInternal !== true || !link.resolvedUrl) continue;
      addReference(
        link.resolvedUrl,
        {
          sourceUrl,
          signalType: 'internal-link',
          declaredUrl: link.href,
        },
        baseUrl,
      );
    }
  }

  for (const entry of input.sitemapEntries) {
    addReference(
      entry.loc,
      {
        sourceUrl: entry.sourceSitemap,
        signalType: 'sitemap',
        declaredUrl: entry.loc,
      },
      input.startUrl,
    );
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rootCauseId, group]) => {
      const references = group.references.sort(
        (a, b) =>
          a.signalType.localeCompare(b.signalType) || a.sourceUrl.localeCompare(b.sourceUrl),
      );
      const signalTypes = [...new Set(references.map((reference) => reference.signalType))];
      return {
        check: 'seo_relationship_redirected_url',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: group.redirectedUrl,
        message: group.references.some((reference) => reference.signalType === 'canonical')
          ? `Canonical веде на URL, що перенаправляється (HTTP ${group.redirect.chain.map((hop) => hop.status).join(' → ')}): ${group.redirectedUrl}`
          : `SEO-сигнали використовують URL, що перенаправляється: ${group.redirectedUrl}`,
        recommendation:
          'Замініть URL у canonical, hreflang, sitemap та внутрішніх посиланнях на кінцеву адресу після редиректу. Переконайтеся, що ці SEO-сигнали ведуть безпосередньо на потрібну сторінку без проміжних перенаправлень.',
        evidence: {
          rootCauseId,
          redirectedUrl: group.redirectedUrl,
          requestedUrl: group.redirect.requestedUrl,
          finalUrl: group.redirect.finalUrl,
          redirectChain: group.redirect.chain,
          signalTypes,
          referenceCount: references.length,
          references,
          confidence: 'confirmed',
        },
        ruleVersion: '1.0',
      } satisfies CheckResult;
    });
}

type RelationshipPage = RelationshipPageSnapshot & { parsed: RelationshipParsedPageSnapshot };

function primaryLanguage(value: string | null | undefined): string | null {
  const normalizedValue = value?.trim().toLowerCase().replaceAll('_', '-');
  if (!normalizedValue || normalizedValue === 'x-default') return null;
  const primary = normalizedValue.split('-')[0];
  return primary && /^[a-z]{2,8}$/.test(primary) ? primary : null;
}

function hasNoIndex(value: string | null | undefined): boolean {
  return (value ?? '').split(/[;,\s]+/u).some((part) => {
    const token = part.split(':').at(-1)?.trim().toLowerCase();
    return token === 'noindex' || token === 'none';
  });
}

function isSameCanonicalSite(targetUrl: string, startUrl: string): boolean {
  try {
    const target = new URL(targetUrl);
    const start = new URL(startUrl);
    const siteHost = (hostname: string) => hostname.toLowerCase().replace(/^www\./u, '');
    return (
      (target.protocol === 'http:' || target.protocol === 'https:') &&
      siteHost(target.hostname) === siteHost(start.hostname) &&
      target.port === start.port
    );
  } catch {
    return false;
  }
}

function relationshipFinding(
  check: string,
  url: string,
  message: string,
  recommendation: string,
  evidence: Record<string, unknown>,
  status: CheckResult['status'] = 'failed',
): CheckResult {
  return {
    check,
    category: 'url relationships',
    scope: 'site',
    severity: 'warning',
    status,
    url,
    message,
    recommendation,
    evidence: { confidence: status === 'insufficient_data' ? 'unknown' : 'confirmed', ...evidence },
    ruleVersion: '1.0',
  };
}

/** Adds cross-page indexability, canonical and language consistency edges to the redirect graph. */
export function analyzeSeoRelationshipDependencies(
  input: AnalyzeUrlRelationshipsInput,
): CheckResult[] {
  const parsedPages = input.pages.filter((page): page is RelationshipPage => page.parsed !== null);
  // One crawl-scoped alias index is shared by all cross-page relationship rules.
  const urlIdentity = createUrlIdentityIndex(input.pages, parsedPages);
  const resolve = urlIdentity.resolve;
  const targetIdentity = urlIdentity.identity;
  const canonicalFor = (page: RelationshipPage) =>
    page.parsed.canonical
      ? resolve(page.parsed.canonical, page.finalUrl ?? page.requestedUrl)
      : null;
  const findings: CheckResult[] = [];
  // Sitemap membership is checked against the same crawl-scoped URL identities
  // used by the other relationship rules, including observed redirect aliases.
  const canonicalSitemapEntriesByIdentity = new Map<string, string[]>();
  for (const entry of input.sitemapEntries) {
    const identity = targetIdentity(entry.loc);
    if (!identity) continue;
    const matches = canonicalSitemapEntriesByIdentity.get(identity) ?? [];
    matches.push(entry.loc);
    canonicalSitemapEntriesByIdentity.set(identity, matches);
  }

  for (const source of parsedPages) {
    const sourceUrl = source.finalUrl ?? source.requestedUrl;
    const canonicalUrl = canonicalFor(source);
    if (canonicalUrl) {
      const targetPage = urlIdentity.getParsed(canonicalUrl);
      const observedTarget = urlIdentity.getObserved(canonicalUrl);
      const targetUrl = observedTarget?.finalUrl ?? targetPage?.finalUrl ?? canonicalUrl;
      if (
        input.sitemapInventoryComplete !== undefined &&
        isSameCanonicalSite(canonicalUrl, input.startUrl)
      ) {
        const canonicalIdentity = targetIdentity(canonicalUrl, observedTarget);
        const sitemapMatches = canonicalIdentity
          ? (canonicalSitemapEntriesByIdentity.get(canonicalIdentity) ?? [])
          : [];
        if (sitemapMatches.length === 0) {
          const inventoryComplete = input.sitemapInventoryComplete;
          findings.push(
            relationshipFinding(
              'seo_relationship_canonical_target_missing_from_sitemap',
              sourceUrl,
              inventoryComplete
                ? 'Canonical-ціль відсутня в sitemap'
                : 'Не вдалося підтвердити наявність canonical-цілі в sitemap',
              inventoryComplete
                ? 'Додайте canonical URL до sitemap, якщо цільова сторінка має індексуватися. Не додавайте URL із noindex, редиректами або забороною обходу.'
                : 'Перевірте наявність canonical URL у повному sitemap після завершення його завантаження. Відсутність у частковому інвентарі не є підтвердженою помилкою.',
              {
                issueType: inventoryComplete
                  ? 'canonical_target_missing_from_sitemap'
                  : 'canonical_target_sitemap_unverified',
                rootCauseId: `canonical-sitemap:${canonicalIdentity ?? canonicalUrl}`,
                relationshipRole: inventoryComplete ? 'cause' : 'uncertain',
                sourceUrl,
                canonicalUrl,
                targetFinalUrl: targetUrl,
                sitemapInventoryComplete: inventoryComplete,
                matchingSitemapUrls: sitemapMatches,
              },
              inventoryComplete ? 'failed' : 'insufficient_data',
            ),
          );
        }
      }
      if (observedTarget && observedTarget.status !== null && observedTarget.status >= 400) {
        findings.push(
          relationshipFinding(
            'seo_relationship_canonical_target_http_error',
            sourceUrl,
            `Canonical вказує на URL з HTTP ${observedTarget.status}`,
            'Відновіть canonical-ціль або змініть canonical на доступну сторінку з коректною HTTP-відповіддю. Перевірте, чи статус не є навмисним.',
            {
              issueType: 'canonical_target_http_error',
              rootCauseId: `http-target:${targetIdentity(canonicalUrl, observedTarget)}`,
              relationshipRole: 'consequence',
              sourceUrl,
              canonicalUrl,
              targetFinalUrl: targetUrl,
              targetHttpStatus: observedTarget.status,
            },
          ),
        );
      } else if (observedTarget?.error) {
        findings.push(
          relationshipFinding(
            'seo_relationship_canonical_target_fetch_failed',
            sourceUrl,
            'Не вдалося перевірити доступність canonical-цілі',
            'Повторіть перевірку після усунення мережевої помилки. Не змінюйте canonical лише на підставі тимчасової помилки обходу.',
            {
              issueType: 'canonical_target_fetch_failed',
              rootCauseId: `fetch-target:${targetIdentity(canonicalUrl, observedTarget)}`,
              relationshipRole: 'uncertain',
              sourceUrl,
              canonicalUrl,
              targetFinalUrl: targetUrl,
              fetchError: observedTarget.error,
              confidence: 'probable',
            },
          ),
        );
      }
      if (targetPage) {
        const noindexSources = [
          ...(hasNoIndex(targetPage.parsed.metaRobots) ? ['meta robots'] : []),
          ...(hasNoIndex(targetPage.xRobotsTag) ? ['X-Robots-Tag'] : []),
        ];
        if (noindexSources.length > 0) {
          findings.push(
            relationshipFinding(
              'seo_relationship_canonical_noindex',
              sourceUrl,
              'Canonical вказує на сторінку з директивою noindex',
              'Якщо цільова сторінка має бути канонічною, приберіть noindex з meta robots та X-Robots-Tag. Якщо вона навмисно виключена з індексу, змініть canonical на доступну для індексації сторінку або перегляньте сам зв’язок.',
              {
                issueType: 'canonical_target_noindex',
                rootCauseId: `indexability:noindex:${normalized(targetUrl) ?? targetUrl}`,
                relationshipRole: 'consequence',
                sourceUrl,
                canonicalUrl,
                targetFinalUrl: targetUrl,
                noindexSources,
                metaRobots: targetPage.parsed.metaRobots,
                xRobotsTag: targetPage.xRobotsTag ?? null,
              },
            ),
          );
        }
      }

      let robotsDecision: ReturnType<typeof evaluateRobotsAccess> | null = null;
      let robotsStatus = 'unknown';
      try {
        const policy = input.robotsByOrigin?.[new URL(canonicalUrl).origin];
        robotsStatus = policy?.status ?? 'unknown';
        if (policy?.status === 'available' && policy.parsed) {
          robotsDecision = evaluateRobotsAccess(
            policy.parsed,
            canonicalUrl,
            input.userAgent ?? 'SEO-Site-Inspector',
          );
        } else if (policy?.status === 'not_found') {
          robotsDecision = { allowed: true, matchedRule: null, matchedAgent: null };
        }
      } catch {
        // Missing/invalid policy is unknown, never assumed blocked.
      }
      if (robotsDecision && !robotsDecision.allowed) {
        findings.push(
          relationshipFinding(
            'seo_relationship_canonical_robots_blocked',
            sourceUrl,
            'Canonical вказує на URL, заборонений правилами robots.txt',
            'Дозвольте обхід canonical-цілі у robots.txt, якщо пошукові системи мають перевіряти її та враховувати canonical. Якщо блокування навмисне, canonical має вести на іншу доступну сторінку.',
            {
              issueType: 'canonical_target_robots_blocked',
              rootCauseId: `robots:blocked:${normalized(targetUrl) ?? targetUrl}`,
              relationshipRole: 'consequence',
              sourceUrl,
              canonicalUrl,
              targetFinalUrl: targetUrl,
              robotsStatus,
              robotsMatchedRule: robotsDecision.matchedRule,
              robotsMatchedAgent: robotsDecision.matchedAgent,
            },
          ),
        );
      }
    }

    const seenHreflangDeclarations = new Set<string>();
    for (const alternate of source.parsed.hreflang) {
      const hreflangTarget = resolve(alternate.href, sourceUrl);
      if (!hreflangTarget) continue;
      const declarationKey = `${alternate.lang.trim().toLowerCase()}|${hreflangTarget}`;
      if (seenHreflangDeclarations.has(declarationKey)) continue;
      seenHreflangDeclarations.add(declarationKey);
      const target = urlIdentity.getParsed(hreflangTarget);
      const observedTarget = urlIdentity.getObserved(hreflangTarget);
      if (observedTarget && observedTarget.status !== null && observedTarget.status >= 400) {
        findings.push(
          relationshipFinding(
            'seo_relationship_hreflang_target_http_error',
            sourceUrl,
            `Hreflang ${alternate.lang} веде на URL з HTTP ${observedTarget.status}`,
            'Відновіть цільову мовну сторінку або замініть hreflang на її актуальну доступну URL. Переконайтеся, що альтернативна версія справді існує.',
            {
              issueType: 'hreflang_target_http_error',
              rootCauseId: `http-target:${targetIdentity(hreflangTarget, observedTarget)}`,
              relationshipRole: 'consequence',
              sourceUrl,
              hreflangLanguage: alternate.lang,
              hreflangUrl: hreflangTarget,
              targetHttpStatus: observedTarget.status,
            },
          ),
        );
      } else if (observedTarget?.error) {
        findings.push(
          relationshipFinding(
            'seo_relationship_hreflang_target_fetch_failed',
            sourceUrl,
            `Не вдалося перевірити hreflang-ціль ${alternate.lang}`,
            'Повторіть перевірку після усунення мережевої помилки. Тимчасову помилку обходу не слід трактувати як відсутність мовної версії.',
            {
              issueType: 'hreflang_target_fetch_failed',
              rootCauseId: `fetch-target:${targetIdentity(hreflangTarget, observedTarget)}`,
              relationshipRole: 'uncertain',
              sourceUrl,
              hreflangLanguage: alternate.lang,
              hreflangUrl: hreflangTarget,
              fetchError: observedTarget.error,
              confidence: 'probable',
            },
          ),
        );
      }
      if (!target) continue;
      const targetFinalUrl = target.finalUrl ?? target.requestedUrl;
      const sourceIdentity = urlIdentity.identity(sourceUrl);
      const targetUrlIdentity = urlIdentity.identity(hreflangTarget, observedTarget);
      const sourceSelfLanguage = source.parsed.hreflang
        .filter((entry) => {
          const selfTarget = resolve(entry.href, sourceUrl);
          return selfTarget !== null && urlIdentity.identity(selfTarget) === sourceIdentity;
        })
        .map((entry) => primaryLanguage(entry.lang))
        .find((language): language is string => language !== null);
      const sourceLanguage = primaryLanguage(source.parsed.htmlLang) ?? sourceSelfLanguage;

      // Self-reference is handled by the page-level rule. Reciprocity is only
      // asserted when both counterpart HTML documents are present in this snapshot.
      if (sourceIdentity !== targetUrlIdentity) {
        const reciprocityRootCauseId = `hreflang-reciprocity:${[sourceIdentity, targetUrlIdentity].sort().join('<->')}`;
        if (target.parsed.semanticStructure?.metadataTraversalTruncated !== false) {
          findings.push(
            relationshipFinding(
              'seo_relationship_hreflang_reciprocity',
              sourceUrl,
              'Недостатньо даних для перевірки зворотного hreflang-зв’язку',
              'Повторіть перевірку після усунення обмежень витягування метаданих цільової сторінки.',
              {
                issueType: 'hreflang_reciprocity_unverified',
                rootCauseId: reciprocityRootCauseId,
                relationshipRole: 'uncertain',
                confidence: 'unknown',
                sourceUrl,
                targetUrl: targetFinalUrl,
                hreflangLanguage: alternate.lang,
                metadataTraversalTruncated: true,
              },
              'insufficient_data',
            ),
          );
        } else {
          const targetReverseDeclarations = target.parsed.hreflang.map((reverse) => ({
            lang: reverse.lang,
            href: reverse.href,
            resolvedUrl: resolve(reverse.href, targetFinalUrl),
          }));
          const hasReciprocalDeclaration = targetReverseDeclarations.some(
            (reverse) =>
              reverse.resolvedUrl !== null &&
              urlIdentity.identity(reverse.resolvedUrl) === sourceIdentity &&
              (!sourceLanguage || primaryLanguage(reverse.lang) === sourceLanguage),
          );
          if (!hasReciprocalDeclaration) {
            const sameLanguageDeclarations = sourceLanguage
              ? targetReverseDeclarations.filter(
                  (reverse) =>
                    primaryLanguage(reverse.lang) === sourceLanguage &&
                    reverse.resolvedUrl !== null,
                )
              : [];
            const hasUrlMismatch = sameLanguageDeclarations.length > 0;
            const actualReverseDeclaration = sameLanguageDeclarations[0];
            findings.push(
              relationshipFinding(
                'seo_relationship_hreflang_reciprocity',
                sourceUrl,
                hasUrlMismatch
                  ? `Зворотний hreflang на сторінці ${targetFinalUrl} вказує на ${actualReverseDeclaration?.resolvedUrl ?? actualReverseDeclaration?.href}, але очікується ${sourceUrl}`
                  : `Hreflang ${alternate.lang} не має зворотної декларації з цільової сторінки`,
                hasUrlMismatch
                  ? `На сторінці ${targetFinalUrl} виправте hreflang="${actualReverseDeclaration?.lang}": замініть ${actualReverseDeclaration?.resolvedUrl ?? actualReverseDeclaration?.href} на ${sourceUrl}.`
                  : `Додайте на цільову сторінку ${targetFinalUrl} зворотне hreflang-посилання на ${sourceUrl} з мовною міткою "${sourceLanguage ?? 'мови вихідної сторінки'}".`,
                {
                  issueType: hasUrlMismatch
                    ? 'hreflang_reciprocity_url_mismatch'
                    : 'hreflang_reciprocity_missing',
                  rootCauseId: reciprocityRootCauseId,
                  relationshipRole: 'cause',
                  sourceUrl,
                  targetUrl: targetFinalUrl,
                  hreflangLanguage: alternate.lang,
                  expectedSourceLanguage: sourceLanguage,
                  expectedSourceUrl: sourceUrl,
                  actualReverseDeclarations: sameLanguageDeclarations,
                  targetHreflangDeclarations: targetReverseDeclarations,
                },
              ),
            );
          }
        }
      }

      const noindexSources = [
        ...(hasNoIndex(target.parsed.metaRobots) ? ['meta robots'] : []),
        ...(hasNoIndex(target.xRobotsTag) ? ['X-Robots-Tag'] : []),
      ];
      if (noindexSources.length > 0) {
        findings.push(
          relationshipFinding(
            'seo_relationship_hreflang_target_noindex',
            sourceUrl,
            `Hreflang ${alternate.lang} веде на сторінку з директивою noindex`,
            'Якщо мовна версія має бути доступною для пошукової індексації, приберіть noindex з meta robots та X-Robots-Tag. Якщо виключення навмисне, перегляньте hreflang-зв’язок.',
            {
              issueType: 'hreflang_target_noindex',
              rootCauseId: `indexability:noindex:${normalized(targetFinalUrl) ?? targetFinalUrl}`,
              relationshipRole: 'consequence',
              sourceUrl,
              hreflangLanguage: alternate.lang,
              hreflangUrl: hreflangTarget,
              targetFinalUrl,
              noindexSources,
              metaRobots: target.parsed.metaRobots,
              xRobotsTag: target.xRobotsTag ?? null,
            },
          ),
        );
      }

      let hreflangRobotsDecision: ReturnType<typeof evaluateRobotsAccess> | null = null;
      let hreflangRobotsStatus = 'unknown';
      try {
        const policy = input.robotsByOrigin?.[new URL(hreflangTarget).origin];
        hreflangRobotsStatus = policy?.status ?? 'unknown';
        if (policy?.status === 'available' && policy.parsed) {
          hreflangRobotsDecision = evaluateRobotsAccess(
            policy.parsed,
            hreflangTarget,
            input.userAgent ?? 'SEO-Site-Inspector',
          );
        } else if (policy?.status === 'not_found') {
          hreflangRobotsDecision = { allowed: true, matchedRule: null, matchedAgent: null };
        }
      } catch {
        // Missing/invalid policy is unknown, never assumed blocked.
      }
      if (hreflangRobotsDecision && !hreflangRobotsDecision.allowed) {
        findings.push(
          relationshipFinding(
            'seo_relationship_hreflang_target_robots_blocked',
            sourceUrl,
            `Hreflang ${alternate.lang} веде на URL, заборонений правилами robots.txt`,
            'Дозвольте обхід мовної альтернативи у robots.txt, якщо пошукові системи мають знаходити та перевіряти цю версію. Якщо блокування навмисне, перегляньте hreflang-зв’язок.',
            {
              issueType: 'hreflang_target_robots_blocked',
              rootCauseId: `robots:blocked:${normalized(targetFinalUrl) ?? targetFinalUrl}`,
              relationshipRole: 'consequence',
              sourceUrl,
              hreflangLanguage: alternate.lang,
              hreflangUrl: hreflangTarget,
              targetFinalUrl,
              robotsStatus: hreflangRobotsStatus,
              robotsMatchedRule: hreflangRobotsDecision.matchedRule,
              robotsMatchedAgent: hreflangRobotsDecision.matchedAgent,
            },
          ),
        );
      }

      const targetCanonical = canonicalFor(target);

      if (targetCanonical) {
        const canonicalFinal = urlIdentity.getFinal(targetCanonical) ?? targetCanonical;
        const targetFinal = normalized(targetFinalUrl) ?? targetFinalUrl;
        if (canonicalFinal !== targetFinal) {
          findings.push(
            relationshipFinding(
              'seo_relationship_hreflang_canonical_mismatch',
              sourceUrl,
              'Hreflang веде на мовну сторінку, canonical якої вказує на інший URL',
              'Переконайтеся, що canonical кожної мовної версії вказує на її власну основну URL. Не канонізуйте альтернативну мовну сторінку на іншу мову, якщо вона має залишатися окремою версією для індексації.',
              {
                issueType: 'hreflang_target_canonical_mismatch',
                sourceUrl,
                hreflangLanguage: alternate.lang,
                hreflangUrl: hreflangTarget,
                targetFinalUrl,
                targetCanonical,
              },
            ),
          );
        }
      }

      const declaredLanguage = primaryLanguage(alternate.lang);
      const targetHtmlLanguage = primaryLanguage(target.parsed.htmlLang);
      if (declaredLanguage && targetHtmlLanguage && declaredLanguage !== targetHtmlLanguage) {
        findings.push(
          relationshipFinding(
            'seo_relationship_language_conflict',
            sourceUrl,
            'Мова в hreflang не відповідає мові HTML цільової сторінки',
            'Задайте в hreflang код мови, який відповідає фактичному вмісту цільової сторінки, або виправте атрибут html lang, якщо він помилковий. Перевірте обидві мовні версії.',
            {
              issueType: 'hreflang_html_lang_mismatch',
              sourceUrl,
              hreflangLanguage: alternate.lang,
              targetUrl: hreflangTarget,
              targetHtmlLang: target.parsed.htmlLang,
              targetFinalUrl,
            },
          ),
        );
      }
    }

    for (const link of source.parsed.links ?? []) {
      if (link.isInternal !== true || !link.resolvedUrl) continue;
      const internalLinkTarget = resolve(link.resolvedUrl, sourceUrl);
      if (!internalLinkTarget) continue;
      const observedTarget = urlIdentity.getObserved(internalLinkTarget);
      if (!observedTarget) continue;

      const targetPage = urlIdentity.getParsed(internalLinkTarget);
      const targetFinalUrl = observedTarget.finalUrl ?? targetPage?.finalUrl ?? internalLinkTarget;
      const targetKey = normalized(targetFinalUrl) ?? targetFinalUrl;

      if (observedTarget.status !== null && observedTarget.status >= 400) {
        findings.push(
          relationshipFinding(
            'seo_relationship_internal_link_target_http_error',
            sourceUrl,
            `Внутрішнє посилання веде на URL з HTTP ${observedTarget.status}`,
            'Виправте посилання на сторінці-джерелі або відновіть цільову сторінку. Якщо URL був переміщений, оновіть посилання безпосередньо на кінцеву адресу.',
            {
              issueType: 'internal_link_target_http_error',
              rootCauseId: `http-target:${targetIdentity(internalLinkTarget, observedTarget)}`,
              relationshipRole: 'consequence',
              sourceUrl,
              declaredUrl: link.href,
              targetUrl: internalLinkTarget,
              targetFinalUrl,
              targetHttpStatus: observedTarget.status,
              linkText: link.text ?? null,
            },
          ),
        );
      } else if (observedTarget.error) {
        findings.push(
          relationshipFinding(
            'seo_relationship_internal_link_target_fetch_failed',
            sourceUrl,
            'Не вдалося перевірити доступність цілі внутрішнього посилання',
            'Повторіть перевірку після усунення мережевої помилки. Не вважайте сторінку відсутньою лише через тимчасову помилку обходу.',
            {
              issueType: 'internal_link_target_fetch_failed',
              rootCauseId: `fetch-target:${targetIdentity(internalLinkTarget, observedTarget)}`,
              relationshipRole: 'uncertain',
              sourceUrl,
              declaredUrl: link.href,
              targetUrl: internalLinkTarget,
              targetFinalUrl,
              fetchError: observedTarget.error,
              confidence: 'probable',
              linkText: link.text ?? null,
            },
          ),
        );
      }

      if (targetPage) {
        const noindexSources = [
          ...(hasNoIndex(targetPage.parsed.metaRobots) ? ['meta robots'] : []),
          ...(hasNoIndex(targetPage.xRobotsTag) ? ['X-Robots-Tag'] : []),
        ];
        if (noindexSources.length > 0) {
          findings.push(
            relationshipFinding(
              'seo_relationship_internal_link_target_noindex',
              sourceUrl,
              'Внутрішнє посилання веде на сторінку з директивою noindex',
              'Перевірте, чи має цільова сторінка залишатися доступною для індексації. Якщо так, приберіть noindex; якщо ні, перегляньте потребу у внутрішньому посиланні.',
              {
                issueType: 'internal_link_target_noindex',
                rootCauseId: `indexability:noindex:${targetKey}`,
                relationshipRole: 'consequence',
                sourceUrl,
                declaredUrl: link.href,
                targetUrl: internalLinkTarget,
                targetFinalUrl,
                noindexSources,
                metaRobots: targetPage.parsed.metaRobots,
                xRobotsTag: targetPage.xRobotsTag ?? null,
                linkText: link.text ?? null,
              },
            ),
          );
        }
      }

      let robotsDecision: ReturnType<typeof evaluateRobotsAccess> | null = null;
      let robotsStatus = 'unknown';
      try {
        const policy = input.robotsByOrigin?.[new URL(internalLinkTarget).origin];
        robotsStatus = policy?.status ?? 'unknown';
        if (policy?.status === 'available' && policy.parsed) {
          robotsDecision = evaluateRobotsAccess(
            policy.parsed,
            internalLinkTarget,
            input.userAgent ?? 'SEO-Site-Inspector',
          );
        } else if (policy?.status === 'not_found') {
          robotsDecision = { allowed: true, matchedRule: null, matchedAgent: null };
        }
      } catch {
        // Missing/invalid policy is unknown, never assumed blocked.
      }
      if (robotsDecision && !robotsDecision.allowed) {
        findings.push(
          relationshipFinding(
            'seo_relationship_internal_link_target_robots_blocked',
            sourceUrl,
            'Внутрішнє посилання веде на URL, заборонений правилами robots.txt',
            'Перевірте, чи потрібно дозволити обхід цільової сторінки. Якщо блокування навмисне, перегляньте внутрішнє посилання та доступність сторінки для користувачів.',
            {
              issueType: 'internal_link_target_robots_blocked',
              rootCauseId: `robots:blocked:${targetKey}`,
              relationshipRole: 'consequence',
              sourceUrl,
              declaredUrl: link.href,
              targetUrl: internalLinkTarget,
              targetFinalUrl,
              robotsStatus,
              robotsMatchedRule: robotsDecision.matchedRule,
              robotsMatchedAgent: robotsDecision.matchedAgent,
              linkText: link.text ?? null,
            },
          ),
        );
      }
    }

    const selfLanguage = source.parsed.hreflang.find((alternate) => {
      const target = resolve(alternate.href, sourceUrl);
      return (
        target !== null &&
        (urlIdentity.getFinal(target) ?? target) === (normalized(sourceUrl) ?? sourceUrl)
      );
    });
    const declaredSelfLanguage = primaryLanguage(selfLanguage?.lang);
    const htmlLanguage = primaryLanguage(source.parsed.htmlLang);
    if (declaredSelfLanguage && htmlLanguage && declaredSelfLanguage !== htmlLanguage) {
      findings.push(
        relationshipFinding(
          'seo_relationship_language_conflict',
          sourceUrl,
          'Мова self-hreflang не відповідає атрибуту HTML lang цієї сторінки',
          'Узгодьте self-referencing hreflang із фактичною мовою документа та значенням html lang. Перевірте також мовні версії, що посилаються одна на одну.',
          {
            issueType: 'self_hreflang_html_lang_mismatch',
            sourceUrl,
            selfHreflangLanguage: selfLanguage?.lang ?? null,
            htmlLang: source.parsed.htmlLang,
          },
        ),
      );
    }
  }

  // Sitemap entries are indexation declarations too: correlate them with
  // already-observed page metadata and robots policy without issuing requests.
  const seenSitemapTargets = new Set<string>();
  for (const entry of input.sitemapEntries) {
    const sitemapUrl = resolve(entry.loc, input.startUrl);
    if (!sitemapUrl || seenSitemapTargets.has(sitemapUrl)) continue;
    seenSitemapTargets.add(sitemapUrl);

    const targetPage = urlIdentity.getParsed(sitemapUrl);
    const observedTarget = urlIdentity.getObserved(sitemapUrl);
    const targetUrl = observedTarget?.finalUrl ?? targetPage?.finalUrl ?? sitemapUrl;
    const targetKey = normalized(targetUrl) ?? targetUrl;

    if (targetPage) {
      const noindexSources = [
        ...(hasNoIndex(targetPage.parsed.metaRobots) ? ['meta robots'] : []),
        ...(hasNoIndex(targetPage.xRobotsTag) ? ['X-Robots-Tag'] : []),
      ];
      if (noindexSources.length > 0) {
        findings.push(
          relationshipFinding(
            'seo_relationship_sitemap_noindex',
            targetUrl,
            'Sitemap містить URL сторінки з директивою noindex',
            'Видаліть noindex, якщо сторінка має індексуватися, або приберіть URL із sitemap, якщо виключення з індексу навмисне.',
            {
              issueType: 'sitemap_target_noindex',
              rootCauseId: `indexability:noindex:${targetKey}`,
              relationshipRole: 'consequence',
              sitemapUrl,
              sourceSitemap: entry.sourceSitemap,
              targetFinalUrl: targetUrl,
              noindexSources,
              metaRobots: targetPage.parsed.metaRobots,
              xRobotsTag: targetPage.xRobotsTag ?? null,
            },
          ),
        );
      }

      const targetCanonical = canonicalFor(targetPage);
      if (targetCanonical) {
        const canonicalFinal =
          urlIdentity.getFinal(targetCanonical) ??
          normalized(urlIdentity.getObserved(targetCanonical)?.finalUrl ?? targetCanonical) ??
          targetCanonical;
        if (canonicalFinal !== targetKey) {
          findings.push(
            relationshipFinding(
              'seo_relationship_sitemap_canonical_mismatch',
              targetUrl,
              'Sitemap містить URL, canonical якої вказує на іншу сторінку',
              'Оновіть sitemap так, щоб він містив canonical URL сторінки, або перегляньте canonical, якщо URL у sitemap має залишатися основною сторінкою.',
              {
                issueType: 'sitemap_target_canonical_mismatch',
                rootCauseId: `sitemap-canonical:${targetKey}`,
                relationshipRole: 'consequence',
                sitemapUrl,
                sourceSitemap: entry.sourceSitemap,
                targetFinalUrl: targetUrl,
                canonicalUrl: targetCanonical,
                canonicalFinalUrl: canonicalFinal,
              },
            ),
          );
        }
      }
    }

    let robotsDecision: ReturnType<typeof evaluateRobotsAccess> | null = null;
    let robotsStatus = 'unknown';
    try {
      const policy = input.robotsByOrigin?.[new URL(sitemapUrl).origin];
      robotsStatus = policy?.status ?? 'unknown';
      if (policy?.status === 'available' && policy.parsed) {
        robotsDecision = evaluateRobotsAccess(
          policy.parsed,
          sitemapUrl,
          input.userAgent ?? 'SEO-Site-Inspector',
        );
      } else if (policy?.status === 'not_found') {
        robotsDecision = { allowed: true, matchedRule: null, matchedAgent: null };
      }
    } catch {
      // Missing/invalid policy is unknown, never assumed blocked.
    }
    if (robotsDecision && !robotsDecision.allowed) {
      findings.push(
        relationshipFinding(
          'seo_relationship_sitemap_robots_blocked',
          targetUrl,
          'Sitemap містить URL, заборонений правилами robots.txt',
          'Дозвольте обхід URL у robots.txt, якщо сторінка має бути доступною для пошукових систем, або видаліть її із sitemap, якщо блокування навмисне.',
          {
            issueType: 'sitemap_target_robots_blocked',
            rootCauseId: `robots:blocked:${targetKey}`,
            relationshipRole: 'consequence',
            sitemapUrl,
            sourceSitemap: entry.sourceSitemap,
            targetFinalUrl: targetUrl,
            robotsStatus,
            robotsMatchedRule: robotsDecision.matchedRule,
            robotsMatchedAgent: robotsDecision.matchedAgent,
          },
        ),
      );
    }
  }

  // Compare sitemap xhtml:link declarations with each corresponding HTML page.
  // Missing counterpart pages or incomplete source metadata remain uncertain;
  // this rule never fetches a page or treats a partial sitemap as authoritative.
  const sitemapEntriesByIdentity = new Map<string, (typeof input.sitemapEntries)[number]>();
  for (const entry of input.sitemapEntries) {
    const identity = targetIdentity(entry.loc);
    if (identity && !sitemapEntriesByIdentity.has(identity))
      sitemapEntriesByIdentity.set(identity, entry);
  }
  const parsedPageIdentities = new Set(
    parsedPages
      .map((page) => targetIdentity(page.finalUrl ?? page.requestedUrl))
      .filter((identity): identity is string => identity !== null),
  );

  // Sitemap hreflang alternates are cross-document relationships: each
  // same-site alternate should also have its own sitemap <loc>. Cross-domain
  // language sites are valid and are deliberately outside this site's scope.
  // When the inventory is partial, absence is uncertainty rather than failure.
  const seenSitemapAlternateTargets = new Set<string>();
  for (const entry of input.sitemapEntries) {
    const sourceIdentity = targetIdentity(entry.loc);
    for (const alternate of entry.alternates ?? []) {
      // x-default is an optional fallback declaration, not a required sitemap alternate.
      if (alternate.lang.trim().toLowerCase() === 'x-default') continue;
      const alternateUrl = resolve(alternate.href, entry.loc);
      if (!alternateUrl || !isSameCanonicalSite(alternateUrl, input.startUrl)) continue;
      const alternateIdentity = targetIdentity(alternateUrl);
      const declarationKey = `${sourceIdentity ?? entry.loc}|${alternate.lang.trim().toLowerCase()}|${alternateIdentity}`;
      if (seenSitemapAlternateTargets.has(declarationKey)) continue;
      seenSitemapAlternateTargets.add(declarationKey);

      const alternateEntry = sitemapEntriesByIdentity.get(alternateIdentity);
      if (!alternateEntry && input.sitemapInventoryComplete !== undefined) {
        const inventoryComplete = input.sitemapInventoryComplete;
        findings.push(
          relationshipFinding(
            'seo_relationship_sitemap_hreflang_target_missing',
            entry.loc,
            inventoryComplete
              ? 'Мовна альтернатива із sitemap відсутня серед URL sitemap'
              : 'Не вдалося підтвердити наявність мовної альтернативи в повному sitemap',
            inventoryComplete
              ? 'Додайте URL цієї мовної версії до sitemap як окремий <loc> та збережіть узгоджений набір xhtml:link для всіх версій. Не застосовуйте цю вимогу до альтернатив на інших доменах.'
              : 'Перевірте наявність URL мовної альтернативи після повного завантаження sitemap. Частковий інвентар не дозволяє підтвердити її відсутність.',
            {
              issueType: inventoryComplete
                ? 'sitemap_hreflang_target_missing'
                : 'sitemap_hreflang_target_unverified',
              rootCauseId: `hreflang-sitemap-target:${alternateIdentity}`,
              relationshipRole: inventoryComplete ? 'cause' : 'uncertain',
              sourceUrl: entry.loc,
              sourceSitemap: entry.sourceSitemap,
              hreflangLanguage: alternate.lang,
              hreflangUrl: alternateUrl,
              sitemapInventoryComplete: inventoryComplete,
              targetSitemapUrl: null,
            },
            inventoryComplete ? 'failed' : 'insufficient_data',
          ),
        );
      }

      // If the alternate page is in this crawl snapshot, its canonical must
      // resolve to that same page identity. Missing parsed metadata is not a
      // reason to infer a mismatch or to issue another request.
      const alternatePage = urlIdentity.getParsed(alternateUrl);
      const sourcePage = urlIdentity.getParsed(entry.loc);
      const sourceHtmlDeclaresSameAlternate =
        sourcePage?.parsed.hreflang?.some((htmlAlternate) => {
          const htmlAlternateUrl = resolve(
            htmlAlternate.href,
            sourcePage.finalUrl ?? sourcePage.requestedUrl,
          );
          return (
            htmlAlternateUrl !== null &&
            htmlAlternate.lang.trim().toLowerCase() === alternate.lang.trim().toLowerCase() &&
            targetIdentity(htmlAlternateUrl) === alternateIdentity
          );
        }) ?? false;
      if (alternatePage && !sourceHtmlDeclaresSameAlternate) {
        const alternateCanonical = canonicalFor(alternatePage);
        if (alternateCanonical && targetIdentity(alternateCanonical) !== alternateIdentity) {
          findings.push(
            relationshipFinding(
              'seo_relationship_sitemap_hreflang_canonical_mismatch',
              entry.loc,
              'Sitemap hreflang веде на мовну сторінку, canonical якої вказує на інший URL',
              'Узгодьте xhtml:link із canonical цільової мовної сторінки. Якщо ця мовна версія має індексуватися окремо, її canonical має вести на її власну основну URL, а не на іншу сторінку чи мову.',
              {
                issueType: 'sitemap_hreflang_target_canonical_mismatch',
                rootCauseId: `hreflang-canonical:${alternateIdentity}->${targetIdentity(alternateCanonical)}`,
                relationshipRole: 'cause',
                sourceUrl: entry.loc,
                sourceSitemap: entry.sourceSitemap,
                hreflangLanguage: alternate.lang,
                hreflangUrl: alternateUrl,
                targetCanonical: alternateCanonical,
                targetSitemapUrl: alternateEntry?.loc ?? null,
              },
            ),
          );
        }
      }
    }
  }
  for (const entry of input.sitemapEntries) {
    if (!entry.alternates?.length) continue;
    const identity = targetIdentity(entry.loc);
    if (!identity || parsedPageIdentities.has(identity)) continue;
    findings.push(
      relationshipFinding(
        'seo_relationship_sitemap_hreflang_mismatch',
        entry.loc,
        'Немає HTML-сторінки для перевірки мовних альтернатив із sitemap',
        'Переконайтеся, що URL зі sitemap доступний для обходу та що його HTML містить відповідний набір hreflang-посилань. Не змінюйте sitemap лише на підставі відсутності сторінки у вибірці аудиту.',
        {
          issueType: 'sitemap_hreflang_html_unverified',
          rootCauseId: `hreflang-sitemap-html:${identity}`,
          relationshipRole: 'uncertain',
          sourceUrl: entry.loc,
          sitemapUrl: entry.loc,
          sourceSitemap: entry.sourceSitemap,
          sitemapAlternates: entry.alternates,
          missingFromHtml: [],
          reason: 'source_page_not_parsed',
        },
        'insufficient_data',
      ),
    );
  }
  for (const source of parsedPages) {
    const sourceUrl = source.finalUrl ?? source.requestedUrl;
    const sourceIdentity = targetIdentity(sourceUrl);
    const entry = sourceIdentity ? sitemapEntriesByIdentity.get(sourceIdentity) : undefined;
    if (!entry) continue;
    const sitemapAlternates = entry.alternates ?? [];
    const htmlAlternates = source.parsed.hreflang ?? [];
    // HTML hreflang is an independent valid implementation. Only compare the
    // two sources when the sitemap explicitly publishes alternate entries.
    if (sitemapAlternates.length === 0) continue;

    const toPairs = (items: readonly { lang: string; href: string }[], baseUrl: string) => {
      const pairs = new Map<string, { lang: string; href: string }>();
      for (const item of items) {
        const href = resolve(item.href, baseUrl);
        if (!href) continue;
        const lang = item.lang.trim().toLowerCase();
        if (!lang || lang === 'x-default') continue;
        const identity = targetIdentity(href);
        if (identity) pairs.set(`${lang}|${identity}`, { lang, href });
      }
      return pairs;
    };
    const sitemapPairs = toPairs(sitemapAlternates, entry.loc);
    const htmlPairs = toPairs(htmlAlternates, sourceUrl);
    const missingFromSitemap = [...htmlPairs.entries()]
      .filter(([key]) => !sitemapPairs.has(key))
      .map(([, value]) => value);
    const missingFromHtml = [...sitemapPairs.entries()]
      .filter(([key]) => !htmlPairs.has(key))
      .map(([, value]) => value);
    if (missingFromSitemap.length === 0 && missingFromHtml.length === 0) continue;

    const metadataComplete = source.parsed.semanticStructure?.metadataTraversalTruncated === false;
    const inventoryComplete = input.sitemapInventoryComplete === true;
    const confirmed = metadataComplete && inventoryComplete;
    findings.push(
      relationshipFinding(
        'seo_relationship_sitemap_hreflang_mismatch',
        sourceUrl,
        confirmed
          ? 'Мовні альтернативи в sitemap не збігаються з hreflang у HTML сторінки'
          : 'Не вдалося повністю підтвердити узгодженість hreflang між sitemap і HTML',
        confirmed
          ? 'Синхронізуйте xhtml:link у sitemap з hreflang-посиланнями в HTML: використовуйте однакові мовні коди та URL для кожної альтернативи.'
          : 'Перевірте sitemap та HTML після отримання повного sitemap-інвентарю й метаданих сторінки. Поточна різниця є попередньою, а не підтвердженою помилкою.',
        {
          issueType: confirmed
            ? 'sitemap_hreflang_html_mismatch'
            : 'sitemap_hreflang_html_unverified',
          rootCauseId: `hreflang-sitemap-html:${sourceIdentity}`,
          relationshipRole: confirmed ? 'cause' : 'uncertain',
          sourceUrl,
          sitemapUrl: entry.loc,
          sourceSitemap: entry.sourceSitemap,
          missingFromSitemap,
          missingFromHtml,
          sitemapAlternateCount: sitemapPairs.size,
          htmlAlternateCount: htmlPairs.size,
          sitemapInventoryComplete: inventoryComplete,
          metadataTraversalComplete: metadataComplete,
        },
        confirmed ? 'failed' : 'insufficient_data',
      ),
    );
  }

  return findings;
}
