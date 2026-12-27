import { parse } from 'parse5';
import { isWithinCrawlScope } from './url-scope.js';
import { inferPageTemplateSignal, summarizeStructuredData } from './page-template-signals.js';
import { extractStructuredDataRelationships, type StructuredDataRelationship } from './structured-data-relationships.js';

interface HtmlAttribute {
  name: string;
  value: string;
}

interface HtmlNode {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: HtmlAttribute[];
  childNodes?: HtmlNode[];
}

export interface ParsedHeading {
  level: number;
  text: string;
}

export interface ParsedLink {
  href: string;
  resolvedUrl: string | null;
  text: string;
  rel: string[];
  hreflang: string | null;
  target: string | null;
  type: string | null;
  linkKind: 'anchor' | 'area' | 'link';
  isInternal: boolean | null;
}

export interface ParsedImage {
  src: string;
  resolvedSrc: string | null;
  alt: string | null;
  hasAlt: boolean;
  title: string | null;
  loading: string | null;
  width: string | null;
  height: string | null;
}

export interface ParsedJsonLd {
  raw: string;
  parsed: unknown | null;
  valid: boolean;
  error: string | null;
}

export interface HtmlParseDiagnostic {
  code: string;
  line: number | null;
  column: number | null;
}

export interface ParsedListingItem {
  name: string;
  url: string;
  priceText: string;
}

export interface ParsedMainContent {
  hasMainLandmark: boolean;
  headings: ParsedHeading[];
  links: ParsedLink[];
  /** Normalized, bounded visible text from the main landmark; absent on legacy snapshots. */
  text?: string;
  /** True when the main-content text limit was reached; absent on legacy snapshots. */
  textTruncated?: boolean;
  extractionComplete: boolean;
  listingItems?: ParsedListingItem[];
  hasListingControls?: boolean;
}

export interface ParsedPage {
  sourceUrl: string;
  baseUrl: string;
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  metaRobots: string | null;
  htmlLang: string | null;
  headings: ParsedHeading[];
  links: ParsedLink[];
  /** Main-scoped evidence; absent on legacy snapshots created before this field existed. */
  mainContent?: ParsedMainContent;
  hreflang: Array<{ lang: string; href: string; resolvedUrl: string | null }>;
  jsonLd: ParsedJsonLd[];
  structuredData: import('./page-template-signals.js').StructuredDataSummary;
  pageTemplateSignal: import('./page-template-signals.js').PageTemplateSignal;
  structuredDataRelationships: StructuredDataRelationship[];
  openGraph: Record<string, string[]>;
  twitterMetadata: Record<string, string[]>;
  images: ParsedImage[];
  semanticStructure: {
    elementCounts: Record<string, number>;
    landmarkCounts: Record<string, number>;
    headingCount: number;
    imageCount: number;
    linkCount: number;
    parseErrorCount: number;
    traversalTruncated: boolean;
    metadataTraversalTruncated: boolean;
    maxDomDepth: number;
    nestingIssues: Array<{ code: string; element: string; ancestor: string }>;
    sectionsWithoutHeading: number;
    articlesWithoutHeading: number;
  };
  diagnostics: {
    htmlParseErrors: HtmlParseDiagnostic[];
    duplicateTitleElements: number;
    duplicateMetaDescriptions: number;
    duplicateCanonicals: number;
    duplicateH1: number;
    duplicateIds: number;
    duplicateIdSamples: Array<{ id: string; count: number }>;
    textExtractionTruncated: boolean;
  };
}

export interface HtmlParserOptions {
  maxNodes?: number;
  maxDepth?: number;
  /** Opt in to DOM breadcrumb extraction for Pro route analysis; disabled in ordinary audits. */
  includeDomBreadcrumbs?: boolean;
}

const SEMANTIC_ELEMENTS = [
  'article',
  'aside',
  'blockquote',
  'details',
  'dialog',
  'figure',
  'figcaption',
  'footer',
  'header',
  'main',
  'mark',
  'nav',
  'section',
  'summary',
  'time',
] as const;

const LANDMARK_ELEMENTS = ['main', 'nav', 'header', 'footer', 'aside'] as const;
const MAX_MAIN_CONTENT_TEXT_LENGTH = 12_000;

const NESTING_RULES = [
  { element: 'main', ancestor: 'main', code: 'nested-main' },
  { element: 'main', ancestor: 'article', code: 'main-inside-article' },
  { element: 'main', ancestor: 'aside', code: 'main-inside-aside' },
  { element: 'main', ancestor: 'footer', code: 'main-inside-footer' },
  { element: 'main', ancestor: 'header', code: 'main-inside-header' },
  { element: 'main', ancestor: 'nav', code: 'main-inside-nav' },
  // HTML header/footer elements cannot be descendants of another header/footer.
  { element: 'header', ancestor: 'header', code: 'nested-header' },
  { element: 'header', ancestor: 'footer', code: 'header-inside-footer' },
  { element: 'footer', ancestor: 'header', code: 'footer-inside-header' },
  { element: 'footer', ancestor: 'footer', code: 'nested-footer' },
] as const;

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function attributes(node: HtmlNode): Map<string, string> {
  return new Map((node.attrs ?? []).map((attribute) => [attribute.name.toLowerCase(), attribute.value]));
}

function textContent(node: HtmlNode, onTruncated?: () => void): string {
  const parts: string[] = [];
  const stack = [node];
  let visited = 0;
  const maxNodes = 20_000;

  while (stack.length > 0 && visited < maxNodes) {
    const current = stack.pop()!;
    visited += 1;

    if (current.nodeName === '#text' && typeof current.value === 'string') {
      parts.push(current.value);
      continue;
    }

    const children = current.childNodes ?? [];
    const availableSlots = Math.max(0, maxNodes - visited - stack.length);
    const childCount = Math.min(children.length, availableSlots);
    if (childCount < children.length) onTruncated?.();
    for (let index = childCount - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }

  if (stack.length > 0) onTruncated?.();
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function accessibleTextContent(node: HtmlNode, onTruncated?: () => void): string {
  const parts: string[] = [];
  const stack = [node];
  let visited = 0;
  const maxNodes = 20_000;

  while (stack.length > 0 && visited < maxNodes) {
    const current = stack.pop()!;
    visited += 1;
    const attrs = current.tagName ? attributes(current) : null;
    if (attrs?.get('aria-hidden')?.trim().toLowerCase() === 'true') continue;

    if (current.nodeName === '#text' && typeof current.value === 'string') {
      parts.push(current.value);
      continue;
    }

    const children = current.childNodes ?? [];
    const availableSlots = Math.max(0, maxNodes - visited - stack.length);
    const childCount = Math.min(children.length, availableSlots);
    if (childCount < children.length) onTruncated?.();
    for (let index = childCount - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }

  if (stack.length > 0) onTruncated?.();
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function imageAlternativeText(node: HtmlNode, onTruncated?: () => void): string {
  const alternatives: string[] = [];
  const stack = [...(node.childNodes ?? [])];
  let visited = 0;
  const maxNodes = 20_000;

  while (stack.length > 0 && visited < maxNodes) {
    const current = stack.pop()!;
    visited += 1;
    const attrs = current.tagName ? attributes(current) : null;
    if (attrs?.get('aria-hidden')?.trim().toLowerCase() === 'true') continue;

    if (current.tagName?.toLowerCase() === 'img') {
      const alt = attrs?.get('alt')?.trim();
      if (alt) alternatives.push(alt);
    }

    const children = current.childNodes ?? [];
    const availableSlots = Math.max(0, maxNodes - visited - stack.length);
    const childCount = Math.min(children.length, availableSlots);
    if (childCount < children.length) onTruncated?.();
    for (let index = childCount - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }

  if (stack.length > 0) onTruncated?.();
  return alternatives.join(' ').replace(/\s+/g, ' ').trim();
}

function anchorTextContent(node: HtmlNode, onTruncated?: () => void): string {
  const text = textContent(node, onTruncated);
  if (text) return text;

  // Image-only links use the image's alt text as their link text. Preserve it
  // in link evidence rather than reporting an apparently empty anchor.
  const alternatives: string[] = [];
  const stack = [node];
  let visited = 0;
  while (stack.length > 0 && visited < 20_000) {
    const current = stack.pop()!;
    visited += 1;
    if (current.tagName?.toLowerCase() === 'img') {
      const alt = attributes(current).get('alt')?.trim();
      if (alt) alternatives.push(alt);
    }
    const children = current.childNodes ?? [];
    const availableSlots = Math.max(0, 20_000 - visited - stack.length);
    if (children.length > availableSlots) onTruncated?.();
    for (let index = Math.min(children.length, availableSlots) - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push(child);
    }
  }
  if (stack.length > 0) onTruncated?.();
  return alternatives.join(' ').replace(/\s+/g, ' ').trim();
}

function resolveWebUrl(raw: string | null | undefined, baseUrl: string): string | null {
  if (raw === null || raw === undefined) return null;
  try {
    const resolved = new URL(raw, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

function isInternalUrl(resolvedUrl: string | null, sourceUrl: string): boolean | null {
  if (!resolvedUrl) return null;
  try {
    // Keep link classification aligned with crawler scope: apex and www are
    // one site, while unrelated subdomains and non-default ports stay outside.
    return isWithinCrawlScope(resolvedUrl, sourceUrl, false, true);
  } catch {
    return null;
  }
}


type BreadcrumbContainerSource = 'microdata' | 'rdfa' | 'dom';

function samePageResource(left: string, right: string): boolean {
  try {
    const normalize = (value: string) => {
      const url = new URL(value);
      url.hash = '';
      url.pathname = url.pathname.replace(/\/+$/u, '') || '/';
      url.searchParams.sort();
      return url.toString();
    };
    return normalize(left) === normalize(right);
  } catch {
    return false;
  }
}

/**
 * Extracts breadcrumb ancestors from explicit Schema.org Microdata/RDFa or a
 * clearly named/labelled visible breadcrumb container. This is relationship
 * evidence only; it is not used to classify page templates or select audit URLs.
 */
function extractDomBreadcrumbRelationships(
  root: HtmlNode,
  sourceUrl: string,
  baseUrl: string,
): StructuredDataRelationship[] {
  const containers: Array<{ node: HtmlNode; source: BreadcrumbContainerSource; score: number; depth: number }> = [];
  const stack: Array<{ node: HtmlNode; depth: number }> = [{ node: root, depth: 0 }];
  let visited = 0;

  while (stack.length > 0 && visited < 25_000) {
    const current = stack.pop()!;
    visited += 1;
    const node = current.node;
    const attrs = node.tagName ? attributes(node) : null;
    if (attrs) {
      const itemType = attrs.get('itemtype')?.toLowerCase() ?? '';
      const rdfaType = attrs.get('typeof')?.toLowerCase() ?? '';
      const ariaLabel = attrs.get('aria-label')?.trim().toLowerCase() ?? '';
      const classTokens = (attrs.get('class') ?? '').toLowerCase().split(/\s+/u);
      const id = attrs.get('id')?.trim().toLowerCase() ?? '';
      const microdata = /(?:^|[/#])breadcrumblist$/u.test(itemType);
      const rdfa = /(?:^|[/#])breadcrumblist$/u.test(rdfaType);
      const accessible = /(?:breadcrumb|хлібн|хлебн)/u.test(ariaLabel);
      const named = classTokens.some((token) => token === 'breadcrumb' || token === 'breadcrumbs')
        || id === 'breadcrumb' || id === 'breadcrumbs';

      if (microdata || rdfa || accessible || named) {
        containers.push({
          node,
          source: microdata ? 'microdata' : rdfa ? 'rdfa' : 'dom',
          score: microdata ? 4 : rdfa ? 3 : accessible ? 2 : 1,
          depth: current.depth,
        });
      }
    }

    if (current.depth >= 64) continue;
    const children = node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push({ node: child, depth: current.depth + 1 });
    }
  }

  const candidates = containers.sort((a, b) => b.score - a.score || a.depth - b.depth);
  for (const candidate of candidates) {
    const listItems: HtmlNode[] = [];
    const itemStack = [...(candidate.node.childNodes ?? [])].reverse();
    let itemVisits = 0;
    while (itemStack.length > 0 && itemVisits < 5_000) {
      const node = itemStack.pop()!;
      itemVisits += 1;
      if (node.tagName?.toLowerCase() === 'li') {
        listItems.push(node);
        continue;
      }
      const children = node.childNodes ?? [];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child) itemStack.push(child);
      }
    }

    const relationships: StructuredDataRelationship[] = [];
    listItems.forEach((listItem, index) => {
      const descendants: HtmlNode[] = [];
      const nodeStack = [listItem];
      let nodeVisits = 0;
      while (nodeStack.length > 0 && nodeVisits < 1_000) {
        const node = nodeStack.pop()!;
        nodeVisits += 1;
        descendants.push(node);
        const children = node.childNodes ?? [];
        for (let childIndex = children.length - 1; childIndex >= 0; childIndex -= 1) {
          const child = children[childIndex];
          if (child) nodeStack.push(child);
        }
      }

      let targetUrl: string | null = null;
      let itemNode: HtmlNode | null = null;
      let anchorNode: HtmlNode | null = null;
      let nameNode: HtmlNode | null = null;
      let positionNode: HtmlNode | null = null;

      for (const node of descendants) {
        const tag = node.tagName?.toLowerCase();
        const attrs = tag ? attributes(node) : null;
        if (!attrs) continue;
        const properties = (attrs.get('itemprop') ?? '').toLowerCase().split(/\s+/u);
        const rdfaProperties = (attrs.get('property') ?? '').toLowerCase().split(/\s+/u);
        if (tag === 'a' && !anchorNode) anchorNode = node;
        if (!nameNode && (properties.includes('name') || rdfaProperties.includes('name'))) nameNode = node;
        if (!positionNode && (properties.includes('position') || rdfaProperties.includes('position'))) positionNode = node;
        if (!itemNode && (properties.includes('item') || rdfaProperties.includes('item'))) itemNode = node;
      }

      const itemAttrs = itemNode?.tagName ? attributes(itemNode) : null;
      const anchorAttrs = anchorNode?.tagName ? attributes(anchorNode) : null;
      const rawTarget = itemAttrs?.get('itemid')
        ?? itemAttrs?.get('resource')
        ?? itemAttrs?.get('href')
        ?? itemAttrs?.get('about')
        ?? anchorAttrs?.get('href');
      targetUrl = resolveWebUrl(rawTarget, baseUrl);
      if (!targetUrl || isInternalUrl(targetUrl, sourceUrl) !== true || samePageResource(targetUrl, sourceUrl)) return;

      const nameAttrs = nameNode?.tagName ? attributes(nameNode) : null;
      const label = nameNode
        ? (nameAttrs?.get('content') ?? textContent(nameNode)).trim()
        : anchorNode
          ? anchorTextContent(anchorNode).trim()
          : textContent(listItem).trim();
      const positionAttrs = positionNode?.tagName ? attributes(positionNode) : null;
      const rawPosition = positionAttrs?.get('content') ?? positionAttrs?.get('value');
      const parsedPosition = rawPosition ? Number(rawPosition) : Number.NaN;
      const position = Number.isSafeInteger(parsedPosition) && parsedPosition > 0 ? parsedPosition : index + 1;
      const itemType = itemAttrs?.get('itemtype') ?? null;

      relationships.push({
        kind: 'breadcrumb',
        targetUrl,
        position,
        label: label || null,
        itemType,
        listType: 'BreadcrumbList',
        confidence: candidate.source === 'microdata' ? 0.98 : candidate.source === 'rdfa' ? 0.96 : 0.9,
        source: candidate.source,
      });
    });

    if (relationships.length > 0) {
      const byTarget = new Map<string, StructuredDataRelationship>();
      for (const relationship of relationships) {
        const existing = byTarget.get(relationship.targetUrl);
        if (!existing || (relationship.position ?? Infinity) < (existing.position ?? Infinity)) {
          byTarget.set(relationship.targetUrl, relationship);
        }
      }
      return [...byTarget.values()].sort((a, b) =>
        (a.position ?? Infinity) - (b.position ?? Infinity) || a.targetUrl.localeCompare(b.targetUrl),
      );
    }
  }

  return [];
}

const LISTING_PRICE_PATTERN = /(?:\d[\d\s.,]*\s*(?:₴|грн\.?|uah|€|\$|£)|(?:₴|€|\$|£)\s*\d)/iu;
const NON_PRODUCT_ACTION_PATTERN = /^(?:купити|buy|add to cart|add to basket|порівняти|compare|детальніше|details)$/iu;

function productCardCandidate(node: HtmlNode, sourceUrl: string): ParsedListingItem | null {
  const stack: Array<{ node: HtmlNode; depth: number }> = [{ node, depth: 0 }];
  const anchors = new Map<string, string>();
  const textParts: string[] = [];
  let visited = 0;
  while (stack.length > 0 && visited < 500) {
    const current = stack.pop()!;
    visited += 1;
    const tag = current.node.tagName?.toLowerCase();
    const attrs = current.node.tagName ? attributes(current.node) : null;
    if (current.node.nodeName === '#text' && typeof current.node.value === 'string') textParts.push(current.node.value);
    if (attrs?.has('hidden') || attrs?.get('aria-hidden')?.trim().toLowerCase() === 'true') continue;
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') continue;
    if (tag === 'a') {
      const resolvedUrl = resolveWebUrl(attrs?.get('href'), sourceUrl);
      const name = anchorTextContent(current.node).replace(/\s+/g, ' ').trim();
      if (resolvedUrl && isInternalUrl(resolvedUrl, sourceUrl) === true && resolvedUrl !== sourceUrl
        && name.length >= 4 && !NON_PRODUCT_ACTION_PATTERN.test(name)) anchors.set(resolvedUrl, name);
    }
    if (current.depth >= 16) continue;
    const children = current.node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push({ node: child, depth: current.depth + 1 });
    }
  }
  if (stack.length > 0 || anchors.size !== 1) return null;
  const text = textParts.join(' ').replace(/\s+/g, ' ').trim();
  const priceText = text.match(LISTING_PRICE_PATTERN)?.[0]?.trim();
  if (!priceText) return null;
  const [url, name] = [...anchors.entries()][0]!;
  return { name, url, priceText };
}

function extractRepeatedProductListingItems(root: HtmlNode, sourceUrl: string): ParsedListingItem[] {
  const stack: Array<{ node: HtmlNode; ancestors: string[]; depth: number }> = [{ node: root, ancestors: [], depth: 0 }];
  let visited = 0;
  let best: ParsedListingItem[] = [];
  while (stack.length > 0 && visited < 25_000) {
    const current = stack.pop()!;
    visited += 1;
    const tag = current.node.tagName?.toLowerCase();
    const ancestors = tag ? [...current.ancestors, tag] : current.ancestors;
    const excluded = ancestors.some((item) => ['head', 'nav', 'header', 'footer', 'aside', 'dialog'].includes(item));
    if (!excluded) {
      const children = (current.node.childNodes ?? []).filter((child): child is HtmlNode => child?.tagName !== undefined);
      const candidates = children.length >= 3
        ? children.map((child) => productCardCandidate(child, sourceUrl))
          .filter((item): item is ParsedListingItem => item !== null)
        : [];
      const unique = [...new Map(candidates.map((item) => [item.url, item])).values()];
      if (unique.length > best.length) best = unique.slice(0, 50);
    }
    if (current.depth >= 64) continue;
    const children = current.node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push({ node: child, ancestors, depth: current.depth + 1 });
    }
  }
  return best.length >= 3 ? best : [];
}

/**
 * Parses a fetched HTML document without executing scripts or loading subresources.
 * The caller should enforce the HTTP response byte limit before passing the document here.
 */
export function parseHtmlPage(
  html: string,
  sourceUrl: string,
  options: HtmlParserOptions = {},
): ParsedPage {
  let source: URL;
  try {
    source = new URL(sourceUrl);
  } catch {
    throw new TypeError('sourceUrl must be an absolute URL');
  }

  if (source.protocol !== 'http:' && source.protocol !== 'https:') {
    throw new TypeError('sourceUrl must use HTTP or HTTPS');
  }

  const maxNodes = boundedInteger(options.maxNodes, 100_000, 1_000, 500_000);
  const maxDepth = boundedInteger(options.maxDepth, 256, 16, 1_024);
  const parseErrors: HtmlParseDiagnostic[] = [];
  const document = parse(html, {
    onParseError(error) {
      if (parseErrors.length < 1_000) {
        parseErrors.push({
          code: error.code,
          line: error.startLine ?? null,
          column: error.startCol ?? null,
        });
      }
    },
  }) as unknown as HtmlNode;

  let baseHref: string | null = null;
  let baseElementSelected = false;
  let baseTraversalTruncated = false;

  // A document base element is only meaningful in <head>. Locate that element
  // first, then inspect only its subtree instead of walking the entire body
  // before the main parse traversal (which doubled work on large documents).
  const headSearch = [document];
  let headNode: HtmlNode | null = null;
  let headSearchVisited = 0;
  while (headSearch.length > 0 && headSearchVisited < maxNodes && !headNode) {
    const node = headSearch.pop()!;
    headSearchVisited += 1;
    if (node.tagName === 'head') {
      headNode = node;
      break;
    }
    const children = node.childNodes ?? [];
    const availableSlots = Math.max(0, maxNodes - headSearchVisited - headSearch.length);
    if (children.length > availableSlots) baseTraversalTruncated = true;
    for (let index = Math.min(children.length, availableSlots) - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) headSearch.push(child);
    }
  }
  if (!headNode && headSearch.length > 0) baseTraversalTruncated = true;

  if (headNode) {
    const baseStack = [headNode];
    let baseVisited = 0;
    while (baseStack.length > 0 && baseVisited < maxNodes && !baseElementSelected) {
      const node = baseStack.pop()!;
      baseVisited += 1;
      if (node.tagName === 'base') {
        const attrs = attributes(node);
        if (attrs.has('href')) {
          // HTML uses the first base element with an href attribute. If its value
          // is empty or invalid, later base elements must not override it.
          baseElementSelected = true;
          baseHref = resolveWebUrl(attrs.get('href'), source.toString());
        }
      }
      if (baseElementSelected) break;
      const children = node.childNodes ?? [];
      const availableSlots = Math.max(0, maxNodes - baseVisited - baseStack.length);
      if (children.length > availableSlots) baseTraversalTruncated = true;
      for (let index = Math.min(children.length, availableSlots) - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (child) baseStack.push(child);
      }
    }
    if (baseStack.length > 0 && !baseElementSelected) baseTraversalTruncated = true;
  }

  const baseUrl = baseHref ?? source.toString();
  const stack: Array<{ node: HtmlNode; depth: number; ancestors: string[]; sectionAncestors: number[]; articleAncestors: number[]; mainTextExcluded: boolean }> = [{ node: document, depth: 0, ancestors: [], sectionAncestors: [], articleAncestors: [], mainTextExcluded: false }];
  const metaValues: Array<{ key: string; value: string }> = [];
  const titleValues: string[] = [];
  const canonicalValues: string[] = [];
  let canonicalDeclarationCount = 0;
  let metaDescriptionDeclarationCount = 0;
  const headings: ParsedHeading[] = [];
  const headingNodes: HtmlNode[] = [];
  const links: ParsedLink[] = [];
  const mainHeadingIndexes: number[] = [];
  const mainLinkIndexes: number[] = [];
  const mainTextParts: string[] = [];
  let mainTextLength = 0;
  let mainTextTruncated = false;
  // When no semantic <main> landmark exists, retain bounded body evidence
  // outside semantic site chrome. This fallback never overrides a present
  // <main>, and it does not inspect CSS classes or IDs.
  const fallbackHeadingIndexes: number[] = [];
  const fallbackLinkIndexes: number[] = [];
  const fallbackTextParts: string[] = [];
  let fallbackTextLength = 0;
  let fallbackTextTruncated = false;
  const hreflang: ParsedPage['hreflang'] = [];
  const jsonLd: ParsedJsonLd[] = [];
  const microdataTypes: string[] = [];
  const rdfaTypes: string[] = [];
  const vocabularies: string[] = [];
  let itemScopeCount = 0;
  const platformHints = new Set<string>();
  let hasFilterControls = false;
  let hasListingControlElement = false;
  const openGraph: Record<string, string[]> = {};
  const twitterMetadata: Record<string, string[]> = {};
  const images: ParsedImage[] = [];
  const elementCounts: Record<string, number> = {};
  const templateElementCounts: Record<string, number> = {};
  const landmarkCounts: Record<string, number> = {};
  let visited = 0;
  let traversalTruncated = baseTraversalTruncated;
  let metadataTraversalTruncated = false;
  let headSeen = false;
  let textExtractionTruncated = false;
  const extractText = (node: HtmlNode) => textContent(node, () => { textExtractionTruncated = true; });
  let maxDomDepth = 0;
  const nestingIssues: ParsedPage['semanticStructure']['nestingIssues'] = [];
  const sectionRecords: Array<{ hasHeading: boolean; ariaLabel: string | undefined; ariaLabelledBy: string | undefined }> = [];
  const articleRecords: Array<{ hasHeading: boolean; ariaLabel: string | undefined; ariaLabelledBy: string | undefined }> = [];
  const asideRecords: Array<{ ancestors: string[]; ariaLabel: string | undefined; ariaLabelledBy: string | undefined; title: string | undefined }> = [];
  const headingSectionIndexes: Array<number | undefined> = [];
  const headingArticleIndexes: Array<number | undefined> = [];
  const idNodes = new Map<string, HtmlNode>();
  const idCounts = new Map<string, number>();

  while (stack.length > 0) {
    const current = stack.pop()!;
    visited += 1;
    if (visited > maxNodes || current.depth > maxDepth) {
      traversalTruncated = true;
      if (current.node.tagName === 'head' || current.ancestors.includes('head')) {
        metadataTraversalTruncated = true;
      }
      continue;
    }

    maxDomDepth = Math.max(maxDomDepth, current.depth);
    const node = current.node;
    const tag = node.tagName?.toLowerCase();
    const attrs = attributes(node);
    const children = node.childNodes ?? [];
    let sectionIndex: number | null = null;
    let articleIndex: number | null = null;

    if (tag) {
      if (tag === 'head') headSeen = true;
      if (attrs.has('itemscope')) {
        itemScopeCount += 1;
        const itemtype = attrs.get('itemtype')?.trim();
        if (itemtype) microdataTypes.push(itemtype);
      }
      const rdfaType = attrs.get('typeof')?.trim();
      if (rdfaType) rdfaTypes.push(rdfaType);
      const vocab = attrs.get('vocab')?.trim();
      if (vocab) vocabularies.push(vocab);
      for (const rule of NESTING_RULES) {
        if (tag === rule.element && current.ancestors.includes(rule.ancestor)) {
          nestingIssues.push({ code: rule.code, element: tag, ancestor: rule.ancestor });
        }
      }
      elementCounts[tag] = (elementCounts[tag] ?? 0) + 1;
      // Ignore every descendant of global navigation and site chrome, not
      // merely the nav/header/footer elements themselves.
      const insideSiteChrome = ['nav', 'header', 'footer'].includes(tag) ||
        current.ancestors.some((ancestor) => ['nav', 'header', 'footer'].includes(ancestor));
      const insideDocumentHead = tag === 'head' || current.ancestors.includes('head');
      if (!insideSiteChrome && !insideDocumentHead) {
        templateElementCounts[tag] = (templateElementCounts[tag] ?? 0) + 1;
      }
      const controlText = tag === 'select' ? accessibleTextContent(node).toLowerCase() : '';
      const listingSelect = /за замовчуванням|сортува|назва|ціна|рейтинг|показати|sort|price|name|rating|items per page|per page/iu.test(controlText);
      const insideAsideOrDialog = current.ancestors.some((ancestor) => ['aside', 'dialog'].includes(ancestor));
      if (!insideSiteChrome && !insideDocumentHead && !insideAsideOrDialog) {
        if (current.ancestors.includes('main')
          && (tag === 'select' || (tag === 'input' && ['range', 'checkbox'].includes((attrs.get('type') ?? '').toLowerCase())))) {
          hasFilterControls = true;
        }
        if (listingSelect) hasListingControlElement = true;
      }
      if (tag === 'script') {
        const scriptSrc = attrs.get('src') ?? '';
        if (/\bwp-content\b|\bwp-includes\b/i.test(scriptSrc)) platformHints.add('WordPress');
        if (/\bcdn\.shopify\.com\b|\bshopify\b/i.test(scriptSrc)) platformHints.add('Shopify');
        if (/\bprestashop\b/i.test(scriptSrc)) platformHints.add('PrestaShop');
        if (/\bbitrix\b/i.test(scriptSrc)) platformHints.add('1C-Bitrix');
      }
      const elementId = attrs.get('id');
      if (elementId !== undefined && elementId.length > 0) {
        idCounts.set(elementId, (idCounts.get(elementId) ?? 0) + 1);
        if (!idNodes.has(elementId)) idNodes.set(elementId, node);
      }
      if (tag === 'section') {
        sectionIndex = sectionRecords.length;
        sectionRecords.push({
          hasHeading: false,
          ariaLabel: attrs.get('aria-label'),
          ariaLabelledBy: attrs.get('aria-labelledby'),
        });
      }
      if (tag === 'article') {
        articleIndex = articleRecords.length;
        articleRecords.push({
          hasHeading: false,
          ariaLabel: attrs.get('aria-label'),
          ariaLabelledBy: attrs.get('aria-labelledby'),
        });
      }
      if (/^h[1-6]$/.test(tag)) {
        // Resolve heading names after traversal so empty headings do not name sections.
        // Associate each heading with its nearest section, never an outer ancestor.
        headingSectionIndexes.push(current.sectionAncestors.at(-1));
        headingArticleIndexes.push(current.articleAncestors.at(-1));
      }
      const isLandmarkElement = (LANDMARK_ELEMENTS as readonly string[]).includes(tag);
      const headerOrFooterIsScoped = (tag === 'header' || tag === 'footer')
        && current.ancestors.some((ancestor) =>
          ['article', 'aside', 'main', 'nav', 'section'].includes(ancestor),
        );
      if (tag === 'aside') {
        // A nested aside has the generic role only when it has no accessible
        // name. Resolve aria-labelledby after traversal, once IDs are indexed.
        asideRecords.push({
          ancestors: current.ancestors,
          ariaLabel: attrs.get('aria-label'),
          ariaLabelledBy: attrs.get('aria-labelledby'),
          title: attrs.get('title'),
        });
      } else if (isLandmarkElement && !headerOrFooterIsScoped) {
        landmarkCounts[tag] = (landmarkCounts[tag] ?? 0) + 1;
      }

      if (tag === 'title') {
        titleValues.push(extractText(node));
      } else if (tag === 'meta') {
        const key = (attrs.get('name') ?? attrs.get('property') ?? attrs.get('http-equiv') ?? '').trim().toLowerCase();
        const value = attrs.get('content')?.trim() ?? '';
        if (key === 'description') metaDescriptionDeclarationCount += 1;
        if (key && value) {
          metaValues.push({ key, value });
          if (key.startsWith('og:')) (openGraph[key] ??= []).push(value);
          if (key.startsWith('twitter:')) (twitterMetadata[key] ??= []).push(value);
        }
      } else if (tag === 'link') {
        const href = attrs.get('href');
        const rel = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        if (rel.includes('canonical')) canonicalDeclarationCount += 1;
        if (href !== undefined) {
          const resolvedUrl = resolveWebUrl(href, baseUrl);
          const link: ParsedLink = {
            href,
            resolvedUrl,
            text: '',
            rel,
            hreflang: attrs.get('hreflang') ?? null,
            target: attrs.get('target') ?? null,
            type: attrs.get('type') ?? null,
            linkKind: 'link',
            isInternal: isInternalUrl(resolvedUrl, source.toString()),
          };
          links.push(link);
          if (rel.includes('canonical') && resolvedUrl) canonicalValues.push(resolvedUrl);
          if (rel.includes('alternate') && attrs.get('hreflang')) {
            hreflang.push({
              lang: attrs.get('hreflang')!,
              href,
              resolvedUrl,
            });
          }
        }
      } else if (tag === 'a' || tag === 'area') {
        const href = attrs.get('href');
        if (href !== undefined) {
          const resolvedUrl = resolveWebUrl(href, baseUrl);
          links.push({
            href,
            resolvedUrl,
            text: tag === 'a' ? anchorTextContent(node, () => { textExtractionTruncated = true; }) : (attrs.get('alt') ?? ''),
            rel: (attrs.get('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean),
            hreflang: attrs.get('hreflang') ?? null,
            target: attrs.get('target') ?? null,
            type: attrs.get('type') ?? null,
            linkKind: tag === 'a' ? 'anchor' : 'area',
            isInternal: isInternalUrl(resolvedUrl, source.toString()),
          });
          if (current.ancestors.includes('main') && !insideSiteChrome) {
            mainLinkIndexes.push(links.length - 1);
          } else if (
            !current.ancestors.includes('main')
            && !insideSiteChrome
            && !insideDocumentHead
            && !current.ancestors.some((ancestor) => ['aside', 'dialog'].includes(ancestor))
          ) {
            fallbackLinkIndexes.push(links.length - 1);
          }
        }
      } else if (/^h[1-6]$/.test(tag)) {
        headings.push({ level: Number(tag[1]), text: '' });
        headingNodes.push(node);
        if (current.ancestors.includes('main') && !insideSiteChrome) {
          mainHeadingIndexes.push(headings.length - 1);
        } else if (
          !current.ancestors.includes('main')
          && !insideSiteChrome
          && !insideDocumentHead
          && !current.ancestors.some((ancestor) => ['aside', 'dialog'].includes(ancestor))
        ) {
          fallbackHeadingIndexes.push(headings.length - 1);
        }
      } else if (tag === 'img') {
        const srcAttribute = attrs.get('src');
        const src = srcAttribute?.trim() ? srcAttribute : attrs.get('data-src') ?? srcAttribute ?? '';
        images.push({
          src,
          resolvedSrc: resolveWebUrl(src, baseUrl),
          alt: attrs.has('alt') ? attrs.get('alt')! : null,
          hasAlt: attrs.has('alt'),
          title: attrs.get('title') ?? null,
          loading: attrs.get('loading') ?? null,
          width: attrs.get('width') ?? null,
          height: attrs.get('height') ?? null,
        });
      } else if (tag === 'script' && (attrs.get('type') ?? '').split(';')[0]?.trim().toLowerCase() === 'application/ld+json') {
        const raw = extractText(node);
        try {
          jsonLd.push({ raw, parsed: JSON.parse(raw) as unknown, valid: true, error: null });
        } catch (error) {
          jsonLd.push({
            raw,
            parsed: null,
            valid: false,
            error: error instanceof Error ? error.message : 'Invalid JSON',
          });
        }
      }
    }

    // Capture bounded text from the semantic main landmark. If the document
    // has no <main>, use body content outside semantic chrome as a conservative
    // fallback; never inspect CSS hooks or IDs.
    const isTextNode = node.nodeName === '#text' && typeof node.value === 'string';
    const insideExcludedContent = current.ancestors.some((ancestor) =>
      ['head', 'nav', 'header', 'footer', 'aside', 'dialog', 'script', 'style', 'noscript', 'template'].includes(ancestor),
    );
    if (isTextNode && current.ancestors.includes('main') && !current.mainTextExcluded && !insideExcludedContent) {
      const remaining = MAX_MAIN_CONTENT_TEXT_LENGTH - mainTextLength;
      if (node.value!.length > remaining) {
        if (remaining > 0) mainTextParts.push(node.value!.slice(0, remaining));
        mainTextLength = MAX_MAIN_CONTENT_TEXT_LENGTH;
        mainTextTruncated = true;
      } else if (remaining > 0) {
        mainTextParts.push(node.value!);
        mainTextLength += node.value!.length;
      } else if (node.value!.length > 0) {
        mainTextTruncated = true;
      }
    } else if (
      isTextNode
      && !current.ancestors.includes('main')
      && !current.mainTextExcluded
      && !insideExcludedContent
    ) {
      const remaining = MAX_MAIN_CONTENT_TEXT_LENGTH - fallbackTextLength;
      if (node.value!.length > remaining) {
        if (remaining > 0) fallbackTextParts.push(node.value!.slice(0, remaining));
        fallbackTextLength = MAX_MAIN_CONTENT_TEXT_LENGTH;
        fallbackTextTruncated = true;
      } else if (remaining > 0) {
        fallbackTextParts.push(node.value!);
        fallbackTextLength += node.value!.length;
      } else if (node.value!.length > 0) {
        fallbackTextTruncated = true;
      }
    }

    if (children.length > 0 && current.depth >= maxDepth) {
      traversalTruncated = true;
      if (tag === 'head' || current.ancestors.includes('head')) metadataTraversalTruncated = true;
      continue;
    }

    const availableSlots = Math.max(0, maxNodes - visited - stack.length);
    if (children.length > availableSlots) {
      traversalTruncated = true;
      if (tag === 'head' || current.ancestors.includes('head')) metadataTraversalTruncated = true;
    }
    const childCount = Math.min(children.length, availableSlots);
    for (let index = childCount - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child) stack.push({
        node: child,
        depth: current.depth + 1,
        ancestors: tag ? [...current.ancestors, tag] : current.ancestors,
        sectionAncestors: sectionIndex === null ? current.sectionAncestors : [...current.sectionAncestors, sectionIndex],
        articleAncestors: articleIndex === null ? current.articleAncestors : [...current.articleAncestors, articleIndex],
        mainTextExcluded: current.mainTextExcluded || attrs.has('hidden') ||
          attrs.get('aria-hidden')?.trim().toLowerCase() === 'true',
      });
    }
  }

  // Use the heading's accessible name rather than raw descendant text alone.
  // This keeps image-only and ARIA-labelled headings from being misclassified as empty.
  for (let index = 0; index < headingNodes.length; index += 1) {
    const node = headingNodes[index];
    const heading = headings[index];
    if (!node || !heading) continue;
    const attrs = attributes(node);
    let accessibleText = '';
    const labelledBy = attrs.get('aria-labelledby');
    if (labelledBy) {
      accessibleText = labelledBy.trim().split(/\s+/)
        .filter((id) => (idCounts.get(id) ?? 0) === 1)
        .map((id) => idNodes.get(id))
        .filter((referencedNode): referencedNode is HtmlNode => referencedNode !== undefined)
        .map((referencedNode) => accessibleTextContent(referencedNode, () => { textExtractionTruncated = true; }))
        .filter(Boolean)
        .join(' ');
    }
    accessibleText ||= attrs.get('aria-label')?.trim() ?? '';
    accessibleText ||= accessibleTextContent(node, () => { textExtractionTruncated = true; });
    if (!accessibleText) {
      accessibleText = imageAlternativeText(node, () => { textExtractionTruncated = true; });
    }
    heading.text = accessibleText;
    if (accessibleText.trim()) {
      const sectionIndex = headingSectionIndexes[index];
      if (sectionIndex !== undefined) {
        const section = sectionRecords[sectionIndex];
        if (section) section.hasHeading = true;
      }
      const articleIndex = headingArticleIndexes[index];
      if (articleIndex !== undefined) {
        const article = articleRecords[articleIndex];
        if (article) article.hasHeading = true;
      }
    }
  }

  for (const aside of asideRecords) {
    const nestedInSectioningContent = aside.ancestors.some((ancestor) =>
      ['article', 'aside', 'nav', 'section'].includes(ancestor),
    );
    const labelledByText = (aside.ariaLabelledBy ?? '')
      .trim()
      .split(/\s+/)
      .filter((id) => (idCounts.get(id) ?? 0) === 1)
      .map((id) => idNodes.get(id))
      .filter((referencedNode): referencedNode is HtmlNode => referencedNode !== undefined)
      .map((referencedNode) => accessibleTextContent(referencedNode, () => { textExtractionTruncated = true; }))
      .filter(Boolean)
      .join(' ');
    const hasAccessibleName = Boolean(
      aside.ariaLabel?.trim() || labelledByText || aside.title?.trim(),
    );
    if (!nestedInSectioningContent || hasAccessibleName) {
      landmarkCounts.aside = (landmarkCounts.aside ?? 0) + 1;
    }
  }

  const sectionsWithoutHeading = sectionRecords.filter((section) => {
    if (section.hasHeading || section.ariaLabel?.trim()) return false;
    const referencedText = (section.ariaLabelledBy ?? '')
      .trim()
      .split(/\s+/)
      .filter((id) => (idCounts.get(id) ?? 0) === 1)
      .map((id) => idNodes.get(id))
      .filter((referencedNode): referencedNode is HtmlNode => referencedNode !== undefined)
      .map((referencedNode) => accessibleTextContent(referencedNode, () => { textExtractionTruncated = true; }))
      .filter(Boolean)
      .join(' ');
    return !referencedText;
  }).length;
  const articlesWithoutHeading = articleRecords.filter((article) => {
    if (article.hasHeading || article.ariaLabel?.trim()) return false;
    const referencedText = (article.ariaLabelledBy ?? '')
      .trim()
      .split(/\s+/)
      .filter((id) => (idCounts.get(id) ?? 0) === 1)
      .map((id) => idNodes.get(id))
      .filter((referencedNode): referencedNode is HtmlNode => referencedNode !== undefined)
      .map((referencedNode) => accessibleTextContent(referencedNode, () => { textExtractionTruncated = true; }))
      .filter(Boolean)
      .join(' ');
    return !referencedText;
  }).length;
  const descriptions = metaValues.filter((item) => item.key === 'description');
  const robotsValues = metaValues
    .filter((item) => item.key === 'robots' || item.key === 'googlebot')
    .map((item) => item.value);
  const generator = metaValues.find((item) => item.key === 'generator')?.value ?? '';
  if (/wordpress/i.test(generator)) platformHints.add('WordPress');
  if (/shopify/i.test(generator)) platformHints.add('Shopify');
  if (/prestashop/i.test(generator)) platformHints.add('PrestaShop');
  if (/joomla/i.test(generator)) platformHints.add('Joomla');
  if (/drupal/i.test(generator)) platformHints.add('Drupal');
  if (/bitrix/i.test(generator)) platformHints.add('1C-Bitrix');
  // Fingerprint only semantic HTML elements. CSS classes, IDs and styling hooks
  // are intentionally excluded; navigation and global site chrome are excluded too.
  const structuralFingerprint = Object.keys(templateElementCounts)
    .filter((name) => (templateElementCounts[name] ?? 0) > 0)
    .sort();
  const structuredData = summarizeStructuredData({ jsonLd, microdataTypes, rdfaTypes, itemScopeCount, vocabularies });
  const visibleTextForControls = [...mainTextParts, ...fallbackTextParts].join(' ').replace(/\s+/g, ' ').trim();
  const hasListingControls = hasListingControlElement || /(?:показано\s+з\s+\d+\s+по\s+\d+\s+із\s+\d+|page\s+\d+\s+of\s+\d+|sort\s+by|сортувати|показати\s+\d+)/iu.test(visibleTextForControls);
  const detectedListingItems = extractRepeatedProductListingItems(document, source.toString());
  const listingItems = hasListingControls || detectedListingItems.length >= 4 ? detectedListingItems : [];
  const pageTemplateSignal = inferPageTemplateSignal({
    structuredData,
    elementCounts: templateElementCounts,
    hasFilterControls,
    hasProductCards: listingItems.length >= 3,
    platformHints: [...platformHints],
    structuralFingerprint,
  });
  const jsonLdRelationships = extractStructuredDataRelationships(jsonLd, source.toString());
  const domBreadcrumbRelationships = options.includeDomBreadcrumbs
    ? extractDomBreadcrumbRelationships(document, source.toString(), baseUrl)
    : [];
  const relationshipByKey = new Map<string, StructuredDataRelationship>();
  for (const relationship of [...jsonLdRelationships, ...domBreadcrumbRelationships]) {
    const key = relationship.kind + ':' + relationship.targetUrl;
    const existing = relationshipByKey.get(key);
    if (!existing || relationship.confidence > existing.confidence) relationshipByKey.set(key, relationship);
  }
  const structuredDataRelationships = [...relationshipByKey.values()].sort((a, b) =>
    a.kind.localeCompare(b.kind)
    || (a.position ?? Infinity) - (b.position ?? Infinity)
    || a.targetUrl.localeCompare(b.targetUrl),
  );

  const hasMainLandmark = (landmarkCounts.main ?? 0) > 0;
  const selectedHeadingIndexes = hasMainLandmark ? mainHeadingIndexes : fallbackHeadingIndexes;
  const selectedLinkIndexes = hasMainLandmark ? mainLinkIndexes : fallbackLinkIndexes;
  const selectedTextParts = hasMainLandmark ? mainTextParts : fallbackTextParts;
  const selectedTextTruncated = hasMainLandmark ? mainTextTruncated : fallbackTextTruncated;
  const normalizedMainContentText = selectedTextParts.join(' ').replace(/\s+/g, ' ').trim();
  const mainContentText = normalizedMainContentText.slice(0, MAX_MAIN_CONTENT_TEXT_LENGTH);
  const mainContentTextTruncated = selectedTextTruncated || normalizedMainContentText.length > MAX_MAIN_CONTENT_TEXT_LENGTH;

  return {
    sourceUrl: source.toString(),
    baseUrl,
    title: titleValues[0] ?? null,
    metaDescription: descriptions[0]?.value ?? null,
    canonical: canonicalValues[0] ?? null,
    metaRobots: robotsValues.length > 0 ? robotsValues.join(', ') : null,
    htmlLang: (() => {
      const htmlNode = document.childNodes?.find((node) => node.tagName === 'html');
      return htmlNode ? attributes(htmlNode).get('lang') ?? null : null;
    })(),
    headings,
    links,
    mainContent: {
      hasMainLandmark,
      headings: selectedHeadingIndexes.map((index) => headings[index]!).filter(Boolean),
      links: selectedLinkIndexes.map((index) => links[index]!).filter(Boolean),
      text: mainContentText,
      textTruncated: mainContentTextTruncated,
      extractionComplete: !traversalTruncated && !textExtractionTruncated,
      listingItems,
      hasListingControls,
    },
    hreflang,
    jsonLd,
    structuredData,
    pageTemplateSignal,
    structuredDataRelationships,
    openGraph,
    twitterMetadata,
    images,
    semanticStructure: {
      elementCounts: Object.fromEntries(SEMANTIC_ELEMENTS.map((name) => [name, elementCounts[name] ?? 0])),
      landmarkCounts,
      headingCount: headings.length,
      imageCount: images.length,
      linkCount: links.length,
      parseErrorCount: parseErrors.length,
      traversalTruncated,
      metadataTraversalTruncated: metadataTraversalTruncated || (!headSeen && traversalTruncated),
      maxDomDepth,
      nestingIssues,
      sectionsWithoutHeading,
      articlesWithoutHeading,
    },
    diagnostics: {
      htmlParseErrors: parseErrors,
      duplicateTitleElements: Math.max(0, titleValues.length - 1),
      duplicateMetaDescriptions: Math.max(0, metaDescriptionDeclarationCount - 1),
      duplicateCanonicals: Math.max(0, canonicalDeclarationCount - 1),
      duplicateH1: Math.max(0, headings.filter((heading) => heading.level === 1 && heading.text.trim()).length - 1),
      duplicateIds: [...idCounts.values()].reduce((total, count) => total + Math.max(0, count - 1), 0),
      duplicateIdSamples: [...idCounts.entries()]
        .filter(([, count]) => count > 1)
        .slice(0, 100)
        .map(([id, count]) => ({ id, count })),
      textExtractionTruncated,
    },
  };
}
