import type { ScoreModuleId, ScoringConfig, ScoringSeverity } from './types.js';

export const MODULE_WEIGHTS: Record<ScoreModuleId, number> = {
  crawlability_indexability: 20,
  http_status_availability: 15,
  canonical: 10,
  metadata: 10,
  internal_links: 12,
  sitemap: 8,
  headings: 7,
  semantic_structure: 5,
  images: 4,
  structured_data: 4,
  international_seo: 5,
};

export const SEVERITY_PENALTY_FACTORS: Record<ScoringSeverity, number> = {
  critical: 0.7,
  error: 0.275,
  warning: 0.1,
  notice: 0.03,
  recommendation: 0.01,
};

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  version: '1.0',
  moduleWeights: MODULE_WEIGHTS,
  severityPenaltyFactors: SEVERITY_PENALTY_FACTORS,
};

export const CATEGORY_MODULE_MAP: Readonly<Record<string, ScoreModuleId>> = {
  crawlability: 'crawlability_indexability',
  indexability: 'crawlability_indexability',
  'http & status codes': 'http_status_availability',
  'http status': 'http_status_availability',
  canonical: 'canonical',
  metadata: 'metadata',
  'internal links': 'internal_links',
  'external links': 'internal_links',
  sitemap: 'sitemap',
  headings: 'headings',
  'semantic structure': 'semantic_structure',
  images: 'images',
  'structured data': 'structured_data',
  'international seo': 'international_seo',
  internationalization: 'international_seo',
};

export function resolveScoreModule(category: string): ScoreModuleId | undefined {
  return CATEGORY_MODULE_MAP[category.trim().toLowerCase()];
}
