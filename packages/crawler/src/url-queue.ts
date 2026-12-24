import { normalizeUrl } from './url-normalizer.js';
import { TEMPLATE_AUDIT_UNSELECTED_REASON } from './template-audit.js';

export type UrlQueueStatus = 'discovered' | 'queued' | 'processing' | 'completed' | 'skipped' | 'failed';

export interface UrlRetryDiagnostic {
  status: 429 | 503;
  attempt: number;
  retryAfter: string | null;
  cooldownMs: number;
  reason: 'retry_after' | 'fallback_backoff' | 'retry_budget_exhausted';
  exhausted: boolean;
}

export interface UrlQueueItem {
  url: string;
  depth: number;
  status: UrlQueueStatus;
  sources: string[];
  discoveredAt: number;
  updatedAt: number;
  attempts: number;
  skipReason?: string;
  failureReason?: string;
  retryDiagnostics?: UrlRetryDiagnostic[];
}

export interface UrlQueueOptions {
  maxPages?: number;
  maxDepth?: number;
}

export interface UrlQueueOverflowSample {
  url: string;
  depth: number;
  reason: 'Maximum page count reached' | 'Maximum crawl depth reached';
}

export interface UrlQueueSnapshot {
  version: 1;
  items: UrlQueueItem[];
  overflowInternalLinkCount?: number;
  overflowInternalLinkSamples?: UrlQueueOverflowSample[];
}

export class UrlQueue {
  private readonly items = new Map<string, UrlQueueItem>();
  private readonly maxPages: number;
  private readonly maxDepth: number;
  private acceptedCount = 0;
  private overflowInternalLinkCount = 0;
  private readonly overflowInternalLinkSamples: UrlQueueOverflowSample[] = [];
  private readonly overflowSampleUrls = new Set<string>();
  private static readonly MAX_OVERFLOW_SAMPLES = 100;

  constructor(options: UrlQueueOptions = {}, snapshot?: UrlQueueSnapshot) {
    this.maxPages = this.validateLimit(options.maxPages ?? 500, 1, 100_000, 'maxPages');
    this.maxDepth = this.validateLimit(options.maxDepth ?? 10, 0, 100, 'maxDepth');
    if (snapshot) this.restore(snapshot);
  }

  discover(url: string, depth = 0, source = 'unknown'): UrlQueueItem {
    const key = normalizeUrl(url);
    if (!Number.isInteger(depth) || depth < 0 || depth > 100_000) throw new RangeError('Depth must be a non-negative integer.');
    if (typeof source !== 'string' || !source.trim()) throw new TypeError('Source must be non-empty.');
    const normalizedDepth = depth;
    const normalizedSource = source.trim();
    const existing = this.items.get(key);
    if (existing) {
      if (!existing.sources.includes(normalizedSource)) existing.sources.push(normalizedSource);
      if (normalizedDepth < existing.depth && existing.status !== 'processing' && existing.status !== 'completed') {
        existing.depth = normalizedDepth;
        if (existing.status === 'skipped' && existing.skipReason === 'Maximum crawl depth reached') {
          existing.status = 'discovered';
          delete existing.skipReason;
        }
      }
      existing.updatedAt = Date.now();
      return this.copy(existing);
    }

    const now = Date.now();
    const item: UrlQueueItem = {
      url: key,
      depth: normalizedDepth,
      status: 'discovered',
      sources: [normalizedSource],
      discoveredAt: now,
      updatedAt: now,
      attempts: 0,
    };
    this.items.set(key, item);
    return this.copy(item);
  }

  enqueue(url: string, depth = 0, source = 'unknown'): UrlQueueItem {
    const key = normalizeUrl(url);
    if (!Number.isInteger(depth) || depth < 0 || depth > 100_000) throw new RangeError('Depth must be a non-negative integer.');
    if (typeof source !== 'string' || !source.trim()) throw new TypeError('Source must be non-empty.');
    const normalizedSource = source.trim();
    // Link observations remain on their source pages and in the links table.
    // Do not allocate queue records for an unbounded parameterized frontier.
    if (!this.items.has(key) && normalizedSource === 'internal_link') {
      const overflowReason = depth > this.maxDepth
        ? 'Maximum crawl depth reached'
        : this.acceptedCount >= this.maxPages
          ? 'Maximum page count reached'
          : null;
      if (overflowReason) {
        this.overflowInternalLinkCount += 1;
        if (!this.overflowSampleUrls.has(key) && this.overflowInternalLinkSamples.length < UrlQueue.MAX_OVERFLOW_SAMPLES) {
          this.overflowSampleUrls.add(key);
          this.overflowInternalLinkSamples.push({ url: key, depth, reason: overflowReason });
        }
        const now = Date.now();
        return { url: key, depth, status: 'skipped', sources: [normalizedSource], discoveredAt: now,
          updatedAt: now, attempts: 0, skipReason: overflowReason };
      }
    }
    const item = this.discover(key, depth, normalizedSource);
    const stored = this.items.get(item.url)!;
    if (['queued', 'processing', 'completed', 'failed'].includes(stored.status)) {
      this.removeOverflowSample(stored.url);
      return this.copy(stored);
    }
    if (
      stored.status === 'skipped' &&
      stored.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON &&
      normalizedSource === 'internal_link'
    ) {
      // A canonical or hreflang target can be promoted from the unselected
      // sitemap inventory into the relationship-validation fetch set.
      stored.status = 'discovered';
      delete stored.skipReason;
    }
    if (stored.status === 'skipped' && !['Maximum crawl depth reached', 'Maximum page count reached'].includes(stored.skipReason ?? '')) return this.copy(stored);

    const reason = this.skipReason(stored);
    if (reason) {
      stored.status = 'skipped';
      stored.skipReason = reason;
      stored.updatedAt = Date.now();
    } else {
      stored.status = 'queued';
      delete stored.skipReason;
      this.acceptedCount += 1;
      this.removeOverflowSample(stored.url);
      stored.updatedAt = Date.now();
    }
    return this.copy(stored);
  }

  /** Claims at most limit queued URLs in deterministic breadth-first order. */
  claimBatch(limit: number): UrlQueueItem[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1_000) {
      throw new RangeError('Batch limit must be an integer between 1 and 1000.');
    }

    const queued = [...this.items.values()].filter((item) => item.status === 'queued');
    const minimumDepth = queued.reduce((minimum, item) => Math.min(minimum, item.depth), Number.POSITIVE_INFINITY);
    // Do not advance while a shallower worker is still running: it may discover
    // a shorter path to a URL already waiting at a deeper level.
    if ([...this.items.values()].some((item) =>
      item.status === 'processing' && item.depth < minimumDepth,
    )) return [];
    // Drain one depth level at a time to keep discovered depths independent of
    // response timing and worker concurrency.
    const candidates = queued
      .filter((item) => item.depth === minimumDepth)
      .sort((a, b) => a.discoveredAt - b.discoveredAt || a.url.localeCompare(b.url))
      .slice(0, limit);

    const now = Date.now();
    for (const item of candidates) {
      item.status = 'processing';
      item.attempts += 1;
      item.updatedAt = now;
    }
    return candidates.map((item) => this.copy(item));
  }

  claim(): UrlQueueItem | null {
    return this.claimBatch(1)[0] ?? null;
  }

  complete(url: string): UrlQueueItem {
    return this.transition(url, 'processing', 'completed');
  }

  fail(url: string, reason: string): UrlQueueItem {
    const item = this.require(url, 'processing');
    const failureReason = this.validateReason(reason, 'Failure reason');
    item.status = 'failed';
    delete item.skipReason;
    item.failureReason = failureReason;
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  skip(url: string, reason: string): UrlQueueItem {
    const item = this.items.get(normalizeUrl(url));
    if (!item || item.status === 'completed') {
      throw new Error(`URL cannot be skipped in its current state: ${url}`);
    }
    const skipReason = this.validateReason(reason, 'Skip reason');
    if (['queued', 'processing', 'failed'].includes(item.status)) this.acceptedCount -= 1;
    item.status = 'skipped';
    delete item.failureReason;
    item.skipReason = skipReason;
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  /** Re-admits a deliberately deferred inventory URL without fabricating a discovery source. */
  promote(url: string, expectedSkipReason: string): UrlQueueItem {
    const item = this.items.get(normalizeUrl(url));
    if (!item || item.status !== 'skipped' || item.skipReason !== expectedSkipReason) {
      throw new Error(`URL cannot be promoted from its current state: ${url}`);
    }
    const reason = this.skipReason(item);
    if (reason) {
      item.skipReason = reason;
      item.updatedAt = Date.now();
      return this.copy(item);
    }
    item.status = 'queued';
    delete item.skipReason;
    this.acceptedCount += 1;
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  recordRetryDiagnostic(url: string, diagnostic: UrlRetryDiagnostic): UrlQueueItem {
    const item = this.require(url, 'processing');
    item.retryDiagnostics ??= [];
    if (item.retryDiagnostics.length >= 3) throw new Error('URL retry diagnostic limit exceeded');
    item.retryDiagnostics.push({ ...diagnostic });
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  retry(url: string): UrlQueueItem {
    const item = this.require(url, 'failed');
    // A failed item already owns a page-cap slot; retrying it must reuse that
    // reservation rather than competing with itself for another slot.
    const reason = this.skipReason(item, true);
    item.status = reason ? 'skipped' : 'queued';
    if (reason) item.skipReason = reason;
    else delete item.skipReason;
    delete item.failureReason;
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  get(url: string): UrlQueueItem | null {
    const item = this.items.get(normalizeUrl(url));
    return item ? this.copy(item) : null;
  }

  list(): UrlQueueItem[] {
    return [...this.items.values()].map((item) => this.copy(item));
  }

  counts(): Record<UrlQueueStatus, number> {
    const result: Record<UrlQueueStatus, number> = {
      discovered: 0, queued: 0, processing: 0, completed: 0, skipped: 0, failed: 0,
    };
    for (const item of this.items.values()) result[item.status] += 1;
    return result;
  }

  snapshot(): UrlQueueSnapshot {
    return {
      version: 1,
      items: this.list(),
      ...(this.overflowInternalLinkCount > 0 ? {
        overflowInternalLinkCount: this.overflowInternalLinkCount,
        overflowInternalLinkSamples: this.overflowInternalLinkSamples.map((sample) => ({ ...sample })),
      } : {}),
    };
  }

  /** Requeues interrupted work so a restored queue can resume safely. */
  recoverInterrupted(): number {
    let recovered = 0;
    for (const item of this.items.values()) {
      if (item.status === 'processing') {
        item.status = 'queued';
        item.updatedAt = Date.now();
        recovered += 1;
      } else if (item.status === 'discovered') {
        // A persisted discovery may have been captured before enqueue applied
        // depth/page limits. Re-run admission so it becomes queued or skipped.
        this.enqueue(item.url, item.depth, item.sources[0] ?? 'unknown');
        recovered += 1;
      }
    }
    return recovered;
  }

  private removeOverflowSample(url: string): void {
    if (!this.overflowSampleUrls.delete(url)) return;
    const index = this.overflowInternalLinkSamples.findIndex((sample) => sample.url === url);
    if (index >= 0) this.overflowInternalLinkSamples.splice(index, 1);
  }

  private skipReason(item: UrlQueueItem, reusingReservedSlot = false): string | null {
    if (item.depth > this.maxDepth) return 'Maximum crawl depth reached';
    // Failed URLs still consumed a crawl attempt and must not free capacity
    // for an unlimited stream of new failing URLs. Exclude the current item so
    // retrying that same URL can reuse its already-reserved slot.
    // Keep this check O(1): discovery can contain tens of thousands of links
    // even though only maxPages URLs may be crawled.
    const acceptedWithoutCurrentReservation = this.acceptedCount - (reusingReservedSlot ? 1 : 0);
    if (acceptedWithoutCurrentReservation >= this.maxPages) return 'Maximum page count reached';
    return null;
  }

  private transition(url: string, from: UrlQueueStatus, to: UrlQueueStatus): UrlQueueItem {
    const item = this.require(url, from);
    item.status = to;
    item.updatedAt = Date.now();
    return this.copy(item);
  }

  private require(url: string, status: UrlQueueStatus): UrlQueueItem {
    const item = this.items.get(normalizeUrl(url));
    if (!item || item.status !== status) {
      throw new Error(`URL must be in state ${status}: ${url}`);
    }
    return item;
  }

  private restore(snapshot: UrlQueueSnapshot): void {
    if (snapshot.version !== 1 || !Array.isArray(snapshot.items) ||
        (snapshot.overflowInternalLinkCount !== undefined &&
          (!Number.isInteger(snapshot.overflowInternalLinkCount) || snapshot.overflowInternalLinkCount < 0)) ||
        (snapshot.overflowInternalLinkSamples !== undefined &&
          (!Array.isArray(snapshot.overflowInternalLinkSamples) || snapshot.overflowInternalLinkSamples.length > UrlQueue.MAX_OVERFLOW_SAMPLES))) {
      throw new Error('Unsupported URL queue snapshot');
    }
    this.overflowInternalLinkCount = snapshot.overflowInternalLinkCount ?? 0;
    for (const sample of snapshot.overflowInternalLinkSamples ?? []) {
      let normalized: string;
      try { normalized = normalizeUrl(sample.url); } catch { throw new Error('Invalid URL queue overflow sample'); }
      if (normalized !== sample.url || !Number.isInteger(sample.depth) || sample.depth < 0 || sample.depth > 100_000 ||
          !['Maximum page count reached', 'Maximum crawl depth reached'].includes(sample.reason) || this.overflowSampleUrls.has(normalized)) {
        throw new Error('Invalid URL queue overflow sample');
      }
      this.overflowSampleUrls.add(normalized);
      this.overflowInternalLinkSamples.push({ ...sample });
    }
    if (this.overflowInternalLinkSamples.length > this.overflowInternalLinkCount) throw new Error('URL queue overflow samples exceed omitted link count');
    for (const candidate of snapshot.items) {
      if (!candidate || typeof candidate.url !== 'string') throw new Error('Invalid URL queue snapshot item');
      let key: string;
      try { key = normalizeUrl(candidate.url); } catch { throw new Error('Invalid URL queue snapshot URL'); }
      if (key !== candidate.url || this.items.has(key) ||
          !Number.isInteger(candidate.depth) || candidate.depth < 0 || candidate.depth > 100_000 ||
          (['queued', 'processing'].includes(candidate.status) && candidate.depth > this.maxDepth) ||
          !['discovered', 'queued', 'processing', 'completed', 'skipped', 'failed'].includes(candidate.status) ||
          !Array.isArray(candidate.sources) || candidate.sources.length === 0 ||
          candidate.sources.some((source) => typeof source !== 'string' || !source.trim()) ||
          !Number.isFinite(candidate.discoveredAt) || candidate.discoveredAt < 0 ||
          !Number.isFinite(candidate.updatedAt) || candidate.updatedAt < candidate.discoveredAt ||
          !Number.isInteger(candidate.attempts) || candidate.attempts < 0 ||
          (candidate.skipReason !== undefined && (typeof candidate.skipReason !== 'string' || !candidate.skipReason.trim())) ||
          (candidate.failureReason !== undefined && (typeof candidate.failureReason !== 'string' || !candidate.failureReason.trim())) ||
          (candidate.retryDiagnostics !== undefined && (!Array.isArray(candidate.retryDiagnostics) || candidate.retryDiagnostics.length > 3 || candidate.retryDiagnostics.some((entry) =>
            !entry || ![429, 503].includes(entry.status) || !Number.isInteger(entry.attempt) || entry.attempt < 1 || entry.attempt > 3 ||
            (entry.retryAfter !== null && typeof entry.retryAfter !== 'string') || !Number.isFinite(entry.cooldownMs) || entry.cooldownMs < 0 || entry.cooldownMs > 60_000 ||
            !['retry_after', 'fallback_backoff', 'retry_budget_exhausted'].includes(entry.reason) || typeof entry.exhausted !== 'boolean'
          ))) ||
          (candidate.status === 'skipped'
            ? candidate.skipReason === undefined || candidate.failureReason !== undefined
            : candidate.skipReason !== undefined) ||
          (candidate.status === 'failed'
            ? candidate.failureReason === undefined || candidate.skipReason !== undefined
            : candidate.failureReason !== undefined) ||
          (['processing', 'completed', 'failed'].includes(candidate.status) && candidate.attempts < 1)) {
        throw new Error('Invalid URL queue snapshot item');
      }
      this.items.set(key, this.copy(candidate));
    }
    for (const item of this.items.values()) {
      if (['queued', 'processing', 'completed', 'failed'].includes(item.status)) {
        this.removeOverflowSample(item.url);
      }
    }
    this.acceptedCount = [...this.items.values()].filter((item) =>
      ['queued', 'processing', 'completed', 'failed'].includes(item.status),
    ).length;
    if (this.acceptedCount > this.maxPages) throw new Error('URL queue snapshot exceeds maxPages');
  }

  private validateLimit(value: number, min: number, max: number, name: string): number {
    if (!Number.isInteger(value)) throw new RangeError(`${name} must be an integer.`);
    return Math.max(min, Math.min(value, max));
  }

  private validateReason(reason: string, name: string): string {
    if (typeof reason !== 'string' || !reason.trim()) throw new TypeError(`${name} must be non-empty.`);
    return reason.trim();
  }

  private copy(item: UrlQueueItem): UrlQueueItem {
    return { ...item, sources: [...item.sources], ...(item.retryDiagnostics ? { retryDiagnostics: item.retryDiagnostics.map((entry) => ({ ...entry })) } : {}) };
  }
}
