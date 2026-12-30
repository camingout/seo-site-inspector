export type ProBreadcrumbSource = 'json_ld' | 'microdata' | 'rdfa' | 'dom';

export type ProRouteEvidenceSource =
  'breadcrumb' | 'url_path' | 'internal_link' | 'hreflang' | 'canonical' | 'sitemap';

export type ProRouteVerification =
  'declared' | 'candidate' | 'verified' | 'conflict' | 'unavailable' | 'not_observed';

export interface ProBreadcrumbFact {
  targetUrl: string;
  position: number | null;
  label: string | null;
  source?: ProBreadcrumbSource;
  confidence?: number;
}

export interface ProHreflangFact {
  lang: string;
  href?: string;
  resolvedUrl: string | null;
}

export interface ProPageFacts {
  sourceUrl: string;
  title?: string | null;
  canonical?: string | null;
  htmlLang?: string | null;
  metaRobots?: string | null;
  metadataTraversalComplete?: boolean;
  links?: readonly {
    href: string;
    resolvedUrl: string | null;
    text: string;
    isInternal: boolean | null;
  }[];
  breadcrumbs?: readonly ProBreadcrumbFact[];
  hreflang?: readonly ProHreflangFact[];
}

export interface ProRouteEvidence {
  source: ProRouteEvidenceSource;
  verification: ProRouteVerification;
  confidence?: number;
  position?: number | null;
  label?: string | null;
  language?: string | null;
}

export interface ProRouteCandidate {
  url: string;
  relation: 'parent_page' | 'language_alternate';
  evidence: ProRouteEvidence[];
}

export interface ProDeclaredBreadcrumb {
  url: string;
  position: number;
  label: string | null;
  source: ProBreadcrumbSource | 'unknown';
  confidence?: number;
}

export interface ProRouteModel {
  requestedTerminalUrl: string;
  terminalUrl: string;
  breadcrumbStatus: 'found' | 'partial' | 'not_found';
  /** Only the breadcrumb-declared chain. URL-derived candidates are never inserted here. */
  declaredRoute: ProDeclaredBreadcrumb[];
  /** Possible parent URLs derived from path segments, nearest parent first. */
  urlHierarchyCandidates: string[];
  /** Deduplicated fetch candidates with independent evidence retained. */
  candidates: ProRouteCandidate[];
  /** Language alternates declared by the terminal page; these are parallel branches. */
  terminalLanguageAlternates: Array<{ lang: string; url: string }>;
}
