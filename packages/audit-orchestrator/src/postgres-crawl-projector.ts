import type { TransactionSql } from 'postgres';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';
import { evaluateRobotsAccess, normalizeUrl, type CrawlSessionState, type RobotsFetchResult } from '@seo-inspector/crawler';

type QueueItem = {
  url: string; depth: number; status: 'discovered' | 'queued' | 'processing' | 'completed' | 'skipped' | 'failed';
  skipReason?: string; failureReason?: string; sources: string[];
};
type Page = {
  requestedUrl: string; finalUrl: string | null; depth: number; status: number | null; observationCacheKey?: string;
  contentType: string | null; xRobotsTag?: string | null; parsed: null | {
    title: string | null; metaDescription: string | null; canonical: string | null; metaRobots: string | null;
    htmlLang: string | null; headings: unknown[]; hreflang: unknown[]; openGraph: Record<string, unknown>;
    twitterMetadata: Record<string, unknown>; jsonLd: unknown[]; semanticStructure: Record<string, unknown>;
    images: unknown[]; links: Array<{
      href: string; resolvedUrl: string | null; text: string; rel: string[]; hreflang: string | null;
      target: string | null; type: string | null; linkKind: 'anchor' | 'area' | 'link'; isInternal: boolean | null;
    }>;
  };
  redirectChain: CrawlSessionState['pages'][number]['redirectChain'];
  error: string | null; skipReason: string | null;
};
type Discovery = { url: string; source: 'start_url' | 'sitemap' | 'internal_link' | 'structured_data_relationship' };
type RobotsPolicy = Pick<CrawlSessionState, 'robots'> & { userAgent: string };
type RobotsPoliciesByOrigin = Record<string, RobotsFetchResult>;

export function classifyLinkType(isInternal: boolean | null): 'internal' | 'external' | 'unknown' {
  if (isInternal === true) return 'internal';
  if (isInternal === false) return 'external';
  return 'unknown';
}

function policyForUrl(
  robots: CrawlSessionState['robots'],
  robotsByOrigin: RobotsPoliciesByOrigin | undefined,
  userAgent: string,
  url: string,
): RobotsPolicy {
  let origin: string;
  try { origin = new URL(url).origin; } catch { return { robots, userAgent }; }
  return { robots: robotsByOrigin?.[origin] ?? robots, userAgent };
}

function robotsDecision(policy: RobotsPolicy, url: string): { allowed: boolean | null; matchedRule: string | null } {
  const status = policy.robots.status;
  if (status === 'available' && policy.robots.parsed) {
    const decision = evaluateRobotsAccess(policy.robots.parsed, url, policy.userAgent);
    return { allowed: decision.allowed, matchedRule: decision.matchedRule };
  }
  if (status === 'not_found' || status === 'unavailable') return { allowed: true, matchedRule: null };
  if (status === 'forbidden') return { allowed: false, matchedRule: 'robots.txt returned HTTP 401/403' };
  return { allowed: null, matchedRule: null };
}

async function persistRobotsDecision(
  tx: TransactionSql, auditId: string, urlId: string, url: string, policy: RobotsPolicy, now: string,
): Promise<void> {
  const decision = robotsDecision(policy, url);
  await tx.unsafe(
    `UPDATE urls SET robots_allowed=$1,robots_checked_at=$2::timestamptz,robots_matched_rule=$3
     WHERE audit_id=$4::uuid AND id=$5::uuid`,
    [decision.allowed, now, decision.matchedRule, auditId, urlId],
  );
}

async function projectSitemapDiagnostics(
  tx: TransactionSql, auditId: string, sitemap: NonNullable<CrawlSessionState['sitemap']>, now: string,
): Promise<void> {
  for (const failure of sitemap.failures) {
    const sitemapUrl = failure.sourceSitemap ?? failure.url;
    const affectedUrl = failure.sourceSitemap ? failure.url : '';
    await tx.unsafe(
      `INSERT INTO sitemap_diagnostics (audit_id,sitemap_url,affected_url,code,severity,message,created_at)
       VALUES ($1::uuid,$2,$3,$4,'error',$5,$6::timestamptz)
       ON CONFLICT (audit_id,sitemap_url,affected_url,code) DO UPDATE SET message=EXCLUDED.message`,
      [auditId, sitemapUrl, affectedUrl, failure.code, failure.reason, now],
    );
  }
  for (const warning of sitemap.warnings) {
    const sitemapUrl = warning.sourceSitemap ?? warning.url;
    const affectedUrl = warning.sourceSitemap ? warning.url : '';
    await tx.unsafe(
      `INSERT INTO sitemap_diagnostics (audit_id,sitemap_url,affected_url,code,severity,message,created_at)
       VALUES ($1::uuid,$2,$3,$4,'warning',$5,$6::timestamptz)
       ON CONFLICT (audit_id,sitemap_url,affected_url,code) DO UPDATE SET message=EXCLUDED.message`,
      [auditId, sitemapUrl, affectedUrl, warning.code, warning.reason, now],
    );
  }
}

async function upsertUrl(tx: TransactionSql, auditId: string, item: QueueItem, now: string): Promise<string> {
  const rows = await tx.unsafe<Array<{ id: string }>>(
    `INSERT INTO urls (audit_id,original_url,normalized_url,depth,crawl_status,skip_reason,failure_reason,created_at)
     VALUES ($1::uuid,$2,$2,$3,$4::crawl_status,$5,$6,$7::timestamptz)
     ON CONFLICT (audit_id,normalized_url) DO UPDATE SET
       depth=LEAST(urls.depth,EXCLUDED.depth),
       crawl_status=EXCLUDED.crawl_status,
       skip_reason=EXCLUDED.skip_reason,
       failure_reason=EXCLUDED.failure_reason
     RETURNING id`,
    [auditId, item.url, item.depth, item.status, item.skipReason ?? null, item.failureReason ?? null, now],
  );
  if (!rows[0]) throw new Error('Failed to upsert crawled URL');
  return rows[0].id;
}

async function projectPage(
  tx: TransactionSql, auditId: string, page: Page, now: string,
  robots: CrawlSessionState['robots'], robotsByOrigin: RobotsPoliciesByOrigin | undefined, userAgent: string,
): Promise<void> {
  const normalized = normalizeUrl(page.requestedUrl);
  const queueItem: QueueItem = {
    url: normalized, depth: page.depth,
    status: page.error ? 'failed' : page.status === null && page.skipReason ? 'skipped' : 'completed',
    ...(page.error ? { failureReason: page.error } : {}),
    ...(page.skipReason ? { skipReason: page.skipReason } : {}),
    sources: ['internal_link'],
  };
  const urlId = await upsertUrl(tx, auditId, queueItem, now);
  await persistRobotsDecision(tx, auditId, urlId, normalized, policyForUrl(robots, robotsByOrigin, userAgent, normalized), now);
  await tx.unsafe(
    `UPDATE urls SET http_status=$1,content_type=$2,redirect_target=$3,fetched_at=$4::timestamptz
     WHERE audit_id=$5::uuid AND id=$6::uuid`,
    [page.status, page.contentType, page.finalUrl && page.finalUrl !== page.requestedUrl ? page.finalUrl : null,
      page.status !== null || page.error ? now : null, auditId, urlId],
  );

  if (!page.parsed) {
    await tx.unsafe('DELETE FROM page_snapshots WHERE audit_id=$1::uuid AND url_id=$2::uuid', [auditId, urlId]);
    await tx.unsafe('DELETE FROM links WHERE audit_id=$1::uuid AND source_url_id=$2::uuid', [auditId, urlId]);
    return;
  }

  const parsed = page.parsed;
  await tx.unsafe(
    `INSERT INTO page_snapshots
      (audit_id,url_id,title,meta_description,canonical,meta_robots,html_lang,headings,hreflang,
       open_graph,twitter_metadata,json_ld,semantic_structure,images,response_headers,created_at)
     VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::timestamptz)
     ON CONFLICT (audit_id,url_id) DO UPDATE SET
       title=EXCLUDED.title,meta_description=EXCLUDED.meta_description,canonical=EXCLUDED.canonical,
       meta_robots=EXCLUDED.meta_robots,html_lang=EXCLUDED.html_lang,headings=EXCLUDED.headings,
       hreflang=EXCLUDED.hreflang,open_graph=EXCLUDED.open_graph,twitter_metadata=EXCLUDED.twitter_metadata,
       json_ld=EXCLUDED.json_ld,semantic_structure=EXCLUDED.semantic_structure,images=EXCLUDED.images,
       response_headers=EXCLUDED.response_headers,created_at=EXCLUDED.created_at`,
    [auditId,urlId,parsed.title,parsed.metaDescription,parsed.canonical,parsed.metaRobots,parsed.htmlLang,
      JSON.stringify(parsed.headings),JSON.stringify(parsed.hreflang),JSON.stringify(parsed.openGraph),
      JSON.stringify(parsed.twitterMetadata),JSON.stringify(parsed.jsonLd),JSON.stringify(parsed.semanticStructure),
      JSON.stringify(parsed.images),JSON.stringify({
        xRobotsTag: page.xRobotsTag ?? null,
        redirectChain: page.redirectChain,
      }),now],
  );

  await tx.unsafe('DELETE FROM links WHERE audit_id=$1::uuid AND source_url_id=$2::uuid', [auditId,urlId]);
  // Keep each statement bounded while avoiding one SELECT and INSERT per link.
  const linkChunkSize = 500;
  for (let offset = 0; offset < parsed.links.length; offset += linkChunkSize) {
    const chunk = parsed.links.slice(offset, offset + linkChunkSize);
    const values: (string | number | boolean | null)[] = [auditId, urlId];
    const valueRows = chunk.map((link, index) => {
      const normalizedUrl = link.resolvedUrl ? normalizeUrl(link.resolvedUrl) : null;
      const row = [
        link.href, link.resolvedUrl, normalizedUrl, link.text, JSON.stringify(link.rel),
        link.hreflang, link.target, link.type, link.linkKind, link.isInternal,
        offset + index, classifyLinkType(link.isInternal),
      ];
      const firstParameter = values.length + 1;
      values.push(...row);
      return `(${Array.from({ length: 12 }, (_, column) => {
        const parameter = firstParameter + column;
        const cast = ['text', 'text', 'text', 'text', 'jsonb', 'text', 'text', 'text', 'text', 'boolean', 'integer', 'link_type'][column]!;
        return `$${parameter}::${cast}`;
      }).join(',')})`;
    });
    values.push(now);
    const createdAtParameter = values.length;
    await tx.unsafe(
      `INSERT INTO links
       (audit_id,source_url_id,target_url_id,target_url,href,anchor_text,rel_attributes,hreflang,target,
        resource_type,link_kind,is_internal,occurrence_index,link_type,created_at)
       SELECT $1::uuid,$2::uuid,target.id,COALESCE(link.resolved_url,link.href),link.href,
         link.link_text,link.rel_attributes,link.hreflang,link.target,link.resource_type,
         link.link_kind,link.is_internal,link.occurrence_index,link.link_type,$${createdAtParameter}::timestamptz
       FROM (VALUES ${valueRows.join(',')}) AS link(
         href,resolved_url,normalized_url,link_text,rel_attributes,hreflang,target,resource_type,
         link_kind,is_internal,occurrence_index,link_type
       )
       LEFT JOIN urls target
         ON target.audit_id=$1::uuid AND target.normalized_url=link.normalized_url`,
      values,
    );
  }
}


async function upsertSessionPage(
  tx: TransactionSql,
  auditId: string,
  sessionId: string,
  input: {
    url: string; requestedUrl?: string; depth: number;
    status: QueueItem['status']; sources?: string[];
    robots: CrawlSessionState['robots']; robotsByOrigin?: RobotsPoliciesByOrigin;
    userAgent: string; skipReason?: string; failureReason?: string;
    fetchedAt?: string | null; observationCacheKey?: string;
  },
  now: string,
): Promise<void> {
  const normalizedUrl = normalizeUrl(input.url);
  const policy = policyForUrl(input.robots, input.robotsByOrigin, input.userAgent, normalizedUrl);
  const decision = robotsDecision(policy, normalizedUrl);
  await tx.unsafe(
    `INSERT INTO crawl_session_pages
      (audit_id,session_id,normalized_url,requested_url,depth,queue_status,discovery_sources,
       robots_allowed,robots_checked_at,robots_matched_rule,skip_reason,failure_reason,fetched_at)
     VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7::jsonb,$8,$9::timestamptz,$10,$11,$12,$13::timestamptz)
     ON CONFLICT (session_id,normalized_url) DO UPDATE SET
       requested_url=EXCLUDED.requested_url,
       depth=LEAST(crawl_session_pages.depth,EXCLUDED.depth),
       queue_status=EXCLUDED.queue_status,
       discovery_sources=(SELECT COALESCE(jsonb_agg(DISTINCT value),'[]'::jsonb)
         FROM jsonb_array_elements(crawl_session_pages.discovery_sources || EXCLUDED.discovery_sources) AS source(value)),
       robots_allowed=COALESCE(EXCLUDED.robots_allowed,crawl_session_pages.robots_allowed),
       robots_checked_at=COALESCE(EXCLUDED.robots_checked_at,crawl_session_pages.robots_checked_at),
       robots_matched_rule=COALESCE(EXCLUDED.robots_matched_rule,crawl_session_pages.robots_matched_rule),
       skip_reason=EXCLUDED.skip_reason,failure_reason=EXCLUDED.failure_reason,
       fetched_at=COALESCE(EXCLUDED.fetched_at,crawl_session_pages.fetched_at)`,
    [auditId,sessionId,normalizedUrl,input.requestedUrl ?? input.url,input.depth,input.status,
      JSON.stringify(input.sources ?? []),decision.allowed,now,decision.matchedRule,
      input.skipReason ?? null,input.failureReason ?? null,input.fetchedAt ?? null],
  );
  if (input.observationCacheKey) {
    await tx.unsafe(
      `UPDATE crawl_session_pages SET observation_cache_key=$1
       WHERE audit_id=$2::uuid AND session_id=$3::uuid AND normalized_url=$4`,
      [input.observationCacheKey,auditId,sessionId,normalizedUrl],
    );
  }
}

async function projectSessionPages(
  tx: TransactionSql,
  auditId: string,
  sessionId: string,
  output: CrawlPersistenceOutput,
  now: string,
): Promise<void> {
  if (output.kind === 'initialization') {
    const state = output.state;
    for (const item of state.queueSnapshot.items as QueueItem[]) {
      await upsertSessionPage(tx,auditId,sessionId,{
        url:item.url,depth:item.depth,status:item.status,sources:item.sources,
        robots:state.robots,...(state.robotsByOrigin ? {robotsByOrigin:state.robotsByOrigin} : {}),userAgent:state.options.userAgent,
        ...(item.skipReason ? {skipReason:item.skipReason} : {}),
        ...(item.failureReason ? {failureReason:item.failureReason} : {}),
      },now);
    }
    return;
  }

  const batch = output;
  const queueByUrl = new Map((batch.changedQueueItems as QueueItem[]).map(item => [item.url,item]));
  for (const item of batch.changedQueueItems as QueueItem[]) {
    await upsertSessionPage(tx,auditId,sessionId,{
      url:item.url,depth:item.depth,status:item.status,sources:item.sources,
      robots:batch.robots,...(batch.robotsByOrigin ? {robotsByOrigin:batch.robotsByOrigin} : {}),userAgent:batch.userAgent,
      ...(item.skipReason ? {skipReason:item.skipReason} : {}),
      ...(item.failureReason ? {failureReason:item.failureReason} : {}),
    },now);
  }
  for (const page of batch.processedPages as Page[]) {
    const normalizedUrl = normalizeUrl(page.requestedUrl);
    const queueItem = queueByUrl.get(normalizedUrl);
    const status: QueueItem['status'] = page.error
      ? 'failed'
      : page.status === null && page.skipReason ? 'skipped' : 'completed';
    await upsertSessionPage(tx,auditId,sessionId,{
      url:normalizedUrl,requestedUrl:page.requestedUrl,depth:page.depth,status,
      sources:queueItem?.sources ?? [],
      robots:batch.robots,...(batch.robotsByOrigin ? {robotsByOrigin:batch.robotsByOrigin} : {}),userAgent:batch.userAgent,
      ...(page.skipReason ? {skipReason:page.skipReason} : {}),
      ...(page.error ? {failureReason:page.error} : {}),
      fetchedAt:page.status !== null || page.error ? now : null,
      ...(page.observationCacheKey ? {observationCacheKey:page.observationCacheKey} : {}),
    },now);
  }
}

/** Projects crawler deltas into normalized audit tables inside the job transaction. */
export async function projectCrawlOutput(
  tx: TransactionSql,
  auditId: string,
  output: CrawlPersistenceOutput,
  now: string,
  sessionId?: string,
): Promise<void> {
  if (output.kind === 'initialization') {
    const state = output.state;
    const queueItems = state.queueSnapshot.items as QueueItem[];
    const robotsByOrigin = state.robotsByOrigin;
    const userAgent = state.options.userAgent;

    // Project the initial inventory with a small, fixed number of set-based
    // statements. The initial job and this projection share one transaction,
    // so per-URL SQL round trips can otherwise keep that transaction open long
    // enough for the platform/database timeout to roll the whole enqueue back.
    const urlRows = await tx.unsafe<Array<{ id: string; normalized_url: string }>>(
      `INSERT INTO urls
        (audit_id,original_url,normalized_url,depth,crawl_status,skip_reason,failure_reason,created_at)
       SELECT $1::uuid,item.url,item.url,item.depth,item.status::crawl_status,
         item.skip_reason,item.failure_reason,$3::timestamptz
       FROM jsonb_to_recordset($2::text::jsonb) AS item(
         url text,depth integer,status text,skip_reason text,failure_reason text
       )
       ON CONFLICT (audit_id,normalized_url) DO UPDATE SET
         depth=LEAST(urls.depth,EXCLUDED.depth),
         crawl_status=EXCLUDED.crawl_status,
         skip_reason=EXCLUDED.skip_reason,
         failure_reason=EXCLUDED.failure_reason
       RETURNING id,normalized_url`,
      [auditId, JSON.stringify(queueItems.map(item => ({
        url:item.url,depth:item.depth,status:item.status,
        skip_reason:item.skipReason ?? null,failure_reason:item.failureReason ?? null,
      }))), now],
    );
    const ids = new Map(urlRows.map(row => [row.normalized_url,row.id]));
    if (ids.size !== queueItems.length) {
      throw new Error('Initial crawl inventory did not persist every normalized URL');
    }

    const robotRows = queueItems.map(item => {
      const id = ids.get(item.url);
      if (!id) throw new Error('Initial crawl URL is missing after bulk persistence');
      const decision = robotsDecision(
        policyForUrl(state.robots,robotsByOrigin,userAgent,item.url),item.url,
      );
      return { id,allowed:decision.allowed,matched_rule:decision.matchedRule };
    });
    await tx.unsafe(
      `UPDATE urls AS target SET
         robots_allowed=source.allowed,
         robots_checked_at=$3::timestamptz,
         robots_matched_rule=source.matched_rule
       FROM jsonb_to_recordset($2::text::jsonb) AS source(
         id uuid,allowed boolean,matched_rule text
       )
       WHERE target.audit_id=$1::uuid AND target.id=source.id`,
      [auditId,JSON.stringify(robotRows),now],
    );

    if (state.sitemap) await projectSitemapDiagnostics(tx,auditId,state.sitemap,now);

    if (sessionId) {
      const sessionRows = queueItems.map(item => {
        const decision = robotsDecision(
          policyForUrl(state.robots,robotsByOrigin,userAgent,item.url),item.url,
        );
        return {
          normalized_url:item.url,requested_url:item.url,depth:item.depth,queue_status:item.status,
          discovery_sources:item.sources,robots_allowed:decision.allowed,
          robots_matched_rule:decision.matchedRule,skip_reason:item.skipReason ?? null,
          failure_reason:item.failureReason ?? null,
        };
      });
      await tx.unsafe(
        `INSERT INTO crawl_session_pages
          (audit_id,session_id,normalized_url,requested_url,depth,queue_status,discovery_sources,
           robots_allowed,robots_checked_at,robots_matched_rule,skip_reason,failure_reason)
         SELECT $1::uuid,$2::uuid,source.normalized_url,source.requested_url,source.depth,
           source.queue_status::crawl_status,source.discovery_sources,source.robots_allowed,$4::timestamptz,
           source.robots_matched_rule,source.skip_reason,source.failure_reason
         FROM jsonb_to_recordset($3::text::jsonb) AS source(
           normalized_url text,requested_url text,depth integer,queue_status text,
           discovery_sources jsonb,robots_allowed boolean,robots_matched_rule text,
           skip_reason text,failure_reason text
         )
         ON CONFLICT (session_id,normalized_url) DO UPDATE SET
           requested_url=EXCLUDED.requested_url,
           depth=LEAST(crawl_session_pages.depth,EXCLUDED.depth),
           queue_status=EXCLUDED.queue_status,
           discovery_sources=(SELECT COALESCE(jsonb_agg(DISTINCT value),'[]'::jsonb)
             FROM jsonb_array_elements(crawl_session_pages.discovery_sources || EXCLUDED.discovery_sources) AS source(value)),
           robots_allowed=COALESCE(EXCLUDED.robots_allowed,crawl_session_pages.robots_allowed),
           robots_checked_at=COALESCE(EXCLUDED.robots_checked_at,crawl_session_pages.robots_checked_at),
           robots_matched_rule=COALESCE(EXCLUDED.robots_matched_rule,crawl_session_pages.robots_matched_rule),
           skip_reason=EXCLUDED.skip_reason,failure_reason=EXCLUDED.failure_reason`,
        [auditId,sessionId,JSON.stringify(sessionRows),now],
      );
    }

    const discoveryRows = queueItems.flatMap(item => {
      const urlId = ids.get(item.url)!;
      return item.sources
        .filter(source => source === 'start_url' || source === 'sitemap' ||
          source === 'internal_link' || source === 'structured_data_relationship')
        .map(source => ({url_id:urlId,source}));
    });
    if (discoveryRows.length) {
      await tx.unsafe(
        `INSERT INTO url_discoveries (audit_id,url_id,source,discovered_from,created_at)
         SELECT $1::uuid,source.url_id,source.source::url_source,NULL,$3::timestamptz
         FROM jsonb_to_recordset($2::text::jsonb) AS source(url_id uuid,source text)
         ON CONFLICT (audit_id,url_id,source) DO NOTHING`,
        [auditId,JSON.stringify(discoveryRows),now],
      );
    }

    const sitemapRows = (state.sitemap?.entries ?? []).map(entry => {
      let normalizedUrl: string | null = null;
      let urlId: string | null = null;
      try {
        normalizedUrl=normalizeUrl(entry.loc);
        urlId=ids.get(normalizedUrl) ?? null;
      } catch { /* Invalid locations are represented by sitemap failures, not URL rows. */ }
      return {sitemap_url:entry.sourceSitemap,raw_url:entry.loc,normalized_url:normalizedUrl,url_id:urlId};
    });
    // A sitemap may repeat the same <loc> in one document. Keep the first
    // occurrence for persistence: PostgreSQL cannot apply ON CONFLICT DO UPDATE
    // twice to the same target row within one INSERT statement. Duplicate URL
    // occurrences remain available in the crawler's sitemap diagnostics.
    const uniqueSitemapRows = [...new Map(
      sitemapRows.map(row => [JSON.stringify([row.sitemap_url,row.raw_url]),row]),
    ).values()];
    if (uniqueSitemapRows.length) {
      await tx.unsafe(
        `INSERT INTO sitemap_entries
          (audit_id,sitemap_url,raw_url,normalized_url,status,url_id,created_at)
         SELECT $1::uuid,source.sitemap_url,source.raw_url,source.normalized_url,
           'valid'::sitemap_entry_status,source.url_id,$3::timestamptz
         FROM jsonb_to_recordset($2::text::jsonb) AS source(
           sitemap_url text,raw_url text,normalized_url text,url_id uuid
         )
         ON CONFLICT (audit_id,sitemap_url,raw_url) DO UPDATE SET
           normalized_url=EXCLUDED.normalized_url,status=EXCLUDED.status,url_id=EXCLUDED.url_id`,
        [auditId,JSON.stringify(uniqueSitemapRows),now],
      );
    }
    return;
  }

  const batch=output;
  const robotsByOrigin = batch.robotsByOrigin;
  const userAgent = batch.userAgent;
  for (const item of batch.changedQueueItems as QueueItem[]) {
    const urlId=await upsertUrl(tx,auditId,item,now);
    await persistRobotsDecision(tx,auditId,urlId,item.url,policyForUrl(batch.robots,robotsByOrigin,userAgent,item.url),now);
    // In crawl-only mode sitemap URLs are inventoried but not seeded into the
    // queue. Link their persisted sitemap rows when an internal link later
    // discovers the same normalized URL.
    await tx.unsafe(
      `UPDATE sitemap_entries SET url_id=$1::uuid
       WHERE audit_id=$2::uuid AND normalized_url=$3
         AND url_id IS DISTINCT FROM $1::uuid`,
      [urlId,auditId,item.url],
    );
    for (const source of item.sources) {
      if (source !== 'start_url' && source !== 'sitemap' && source !== 'internal_link' && source !== 'structured_data_relationship') continue;
      await tx.unsafe(
        `INSERT INTO url_discoveries (audit_id,url_id,source,discovered_from,created_at)
         VALUES ($1::uuid,$2::uuid,$3::url_source,NULL,$4::timestamptz)
         ON CONFLICT (audit_id,url_id,source) DO NOTHING`,
        [auditId,urlId,source,now],
      );
    }
  }
  for (const discovery of batch.newDiscoverySources as Discovery[]) {
    const normalized=normalizeUrl(discovery.url);
    const rows=await tx.unsafe<Array<{id:string}>>(
      'SELECT id FROM urls WHERE audit_id=$1::uuid AND normalized_url=$2 LIMIT 1',
      [auditId,normalized],
    );
    if (!rows[0]) throw new Error('Discovery source references a URL missing from the normalized crawl queue');
    await tx.unsafe(
      `INSERT INTO url_discoveries (audit_id,url_id,source,discovered_from,created_at)
       VALUES ($1::uuid,$2::uuid,$3::url_source,NULL,$4::timestamptz)
       ON CONFLICT (audit_id,url_id,source) DO NOTHING`,
      [auditId,rows[0].id,discovery.source,now],
    );
  }
  for (const page of batch.processedPages as Page[]) {
    await projectPage(tx,auditId,page,now,batch.robots,robotsByOrigin,userAgent);
  }
  if (sessionId) await projectSessionPages(tx,auditId,sessionId,output,now);
}
