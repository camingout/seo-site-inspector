import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPostgresClient: vi.fn(),
  checkDomainVersions: vi.fn(),
  executeAuditWorkerOnce: vi.fn(),
  initializeCrawl: vi.fn(),
  createTemplateAuditPlan: vi.fn(),
  validateSitemapPageLimit: vi.fn(),
  createPostgresCrawlSessionRepository: vi.fn(),
  createPostgresCrawlSessionJobRepositories: vi.fn(),
  enqueueCrawlSession: vi.fn(),
  executeCrawlSessionWorkersOnce: vi.fn(),
}));

vi.mock('@seo-inspector/database', () => ({
  createPostgresClient: mocks.createPostgresClient,
}));

vi.mock('@/lib/domain-version-check', () => ({
  checkDomainVersions: mocks.checkDomainVersions,
}));

vi.mock('@/lib/audit-worker', () => ({
  executeAuditWorkerOnce: mocks.executeAuditWorkerOnce,
}));

vi.mock('@seo-inspector/crawler', () => ({
  initializeCrawl: mocks.initializeCrawl,
  createTemplateAuditPlan: mocks.createTemplateAuditPlan,
  MAX_TEMPLATE_AUDIT_PAGES: 25,
  TEMPLATE_AUDIT_UNSELECTED_REASON: 'URL не вибрано для поглибленої перевірки шаблону; інвентаризацію враховано.',
  normalizeUrl: (url: string) => new URL(url).toString(),
  validateSitemapPageLimit: mocks.validateSitemapPageLimit,
}));

vi.mock('@seo-inspector/audit-orchestrator', () => ({
  createPostgresCrawlSessionRepository: mocks.createPostgresCrawlSessionRepository,
  createPostgresCrawlSessionJobRepositories: mocks.createPostgresCrawlSessionJobRepositories,
  enqueueCrawlSession: mocks.enqueueCrawlSession,
}));

vi.mock('@/lib/session-audit-worker', () => ({
  executeCrawlSessionWorkersOnce: mocks.executeCrawlSessionWorkersOnce,
}));

import { POST } from './route.js';

function request(body: unknown, origin = 'https://inspector.example') {
  return new Request('https://inspector.example/api/audits', {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

describe('POST /api/audits domain preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('blocks audit creation when apex and www independently return 200', async () => {
    const domainCheck = {
      domain: 'example.com',
      primaryUrl: null,
      suggestedPrimaryUrl: null,
      ready: false,
      duplicateHosts: true,
      requiresPrimaryChoice: true,
      probes: [],
      warnings: [],
      issues: [
        'Обидва хости — example.com та www.example.com — незалежно повертають 200 OK.',
      ],
    };
    mocks.checkDomainVersions.mockResolvedValue(domainCheck);

    const response = await POST(request({ siteUrl: 'https://example.com/' }));
    const payload = await response.json() as { error: string; domainCheck: typeof domainCheck };

    expect(response.status).toBe(409);
    expect(payload.domainCheck).toEqual(domainCheck);
    expect(payload.error).toContain('Перевірка основної адреси не пройдена');
    expect(mocks.checkDomainVersions).toHaveBeenCalledWith('https://example.com/', undefined);
    expect(mocks.createPostgresClient).not.toHaveBeenCalled();
    expect(mocks.executeAuditWorkerOnce).not.toHaveBeenCalled();
  });

  it('does not allow a selected primary host to bypass unresolved duplicate-host redirects', async () => {
    mocks.checkDomainVersions.mockResolvedValue({
      domain: 'example.com',
      primaryUrl: 'https://example.com/',
      suggestedPrimaryUrl: 'https://example.com/',
      ready: false,
      duplicateHosts: true,
      requiresPrimaryChoice: false,
      probes: [],
      warnings: [],
      issues: ['Обидва хости незалежно повертають 200 OK.'],
    });

    const response = await POST(request({
      siteUrl: 'https://example.com/',
      primaryUrl: 'https://example.com/',
    }));

    expect(response.status).toBe(409);
    expect(mocks.createPostgresClient).not.toHaveBeenCalled();
  });

  it('rejects requests without a same-origin browser origin before domain probing', async () => {
    const response = await POST(request({ siteUrl: 'https://example.com/' }, 'https://attacker.example'));

    expect(response.status).toBe(403);
    expect(mocks.checkDomainVersions).not.toHaveBeenCalled();
    expect(mocks.createPostgresClient).not.toHaveBeenCalled();
  });
});


describe('POST /api/audits independent crawl sessions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('durably enqueues Full and bounded Express sessions before running either queue', async () => {
    const projectId = '11000000-0000-4000-8000-000000000001';
    const txUnsafe = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: projectId }])
      .mockResolvedValueOnce([]);
    const clientUnsafe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'running' }]);
    const begin = vi.fn(async (callback: (tx: { unsafe: typeof txUnsafe }) => Promise<void>) =>
      callback({ unsafe: txUnsafe }));
    const client = { begin, unsafe: clientUnsafe, end: vi.fn().mockResolvedValue(undefined) };
    const sessions = { marker: 'sessions' };
    const fullQueue = { kind: 'full' };
    const expressQueue = { kind: 'express' };
    const expressState = {
      auditScope: { kind: 'express', reason: 'site_exceeds_express_threshold', maxPages: 25, maxDepth: 1 },
      sitemap: null,
    };
    const fullState = {
      auditScope: undefined,
      sitemap: null,
    };
    const workerResult = {
      express: 'completed',
      full: 'queued',
      provisionalReports: 1,
      finalReports: 0,
    };

    mocks.createPostgresClient.mockReturnValue(client);
    mocks.checkDomainVersions.mockResolvedValue({
      domain: 'example.com',
      primaryUrl: 'https://example.com/',
      suggestedPrimaryUrl: 'https://example.com/',
      ready: true,
      duplicateHosts: false,
      requiresPrimaryChoice: false,
      probes: [],
      warnings: [],
      issues: [],
    });
    mocks.initializeCrawl
      .mockResolvedValueOnce(expressState)
      .mockResolvedValueOnce(fullState);
    mocks.createPostgresCrawlSessionRepository.mockReturnValue(sessions);
    mocks.createPostgresCrawlSessionJobRepositories.mockReturnValue({
      express: expressQueue,
      full: fullQueue,
    });
    mocks.enqueueCrawlSession.mockResolvedValue({ job: {}, state: {} });
    mocks.executeCrawlSessionWorkersOnce.mockResolvedValue(workerResult);

    const response = await POST(request({ siteUrl: 'https://example.com/' }));
    const payload = await response.json() as {
      auditId: string;
      status: string;
      worker: typeof workerResult;
      auditScope: { kind: string };
    };

    expect(response.status).toBe(202);
    expect(payload.auditId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(payload.status).toBe('running');
    expect(payload.worker).toEqual(workerResult);
    expect(payload.auditScope.kind).toBe('express');
    expect(begin).toHaveBeenCalledTimes(1);
    const insertAuditCall = txUnsafe.mock.calls[2];
    expect(insertAuditCall?.[0]).toContain("VALUES ($1::uuid,$2::uuid,$3,$4::audit_mode,'queued',$5::text::jsonb,$6::timestamptz)");
    expect(JSON.parse(String(insertAuditCall?.[1]?.[4]))).toMatchObject({ auditType: 'full', startUrl: 'https://example.com/' });
    expect(typeof insertAuditCall?.[1]?.[4]).toBe('string');
    expect(mocks.enqueueCrawlSession).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueCrawlSession).toHaveBeenNthCalledWith(1, fullQueue, expect.objectContaining({
      auditId: payload.auditId,
      initialize: expect.any(Function),
      crawlOptions: expect.objectContaining({ allowExpressFallback: false }),
    }));
    expect(mocks.enqueueCrawlSession).toHaveBeenNthCalledWith(2, expressQueue, expect.objectContaining({
      auditId: payload.auditId,
      initialize: expect.any(Function),
    }));
    expect(mocks.executeCrawlSessionWorkersOnce).toHaveBeenCalledWith(client);
    expect(client.end).toHaveBeenCalled();
  });

  it('persists the bounded template discovery plan before enqueuing the Full session', async () => {
    const projectId = '11000000-0000-4000-8000-000000000003';
    const txUnsafe = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: projectId }])
      .mockResolvedValueOnce([]);
    const clientUnsafe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ status: 'running' }]);
    const begin = vi.fn(async (callback: (tx: { unsafe: typeof txUnsafe }) => Promise<void>) =>
      callback({ unsafe: txUnsafe }));
    const client = { begin, unsafe: clientUnsafe, end: vi.fn().mockResolvedValue(undefined) };
    const fullQueue = { kind: 'full' };
    const root = 'https://example.com/';
    const about = 'https://example.com/about';
    const plan = {
      version: 1,
      inventoryUrlCount: 1006,
      selectedUrlCount: 1,
      templates: [
        {
          key: '/',
          label: 'Головна сторінка',
          urlCount: 1,
          selectedUrls: [root],
          candidateUrls: [root],
          selectionReason: 'Перевірено всі URL цієї групи',
        },
        {
          key: '/:page',
          label: '/:page',
          urlCount: 1,
          selectedUrls: [],
          candidateUrls: [about],
          selectionReason: 'Шаблон не потрапив до вибірки через глобальний ліміт 25 HTML-сторінок',
        },
      ],
    };
    const initialState = {
      options: { maxPages: 500, mode: 'combined' },
      auditScope: undefined,
      sitemap: { entries: [{ loc: root }, { loc: about }, ...Array.from({ length: 1_004 }, (_, index) => ({ loc: `https://example.com/page-${index + 3}` }))] },
      queueSnapshot: {
        version: 1,
        items: [
          { url: root, depth: 0, status: 'queued', sources: ['sitemap'], discoveredAt: 1, updatedAt: 1, attempts: 0 },
          { url: about, depth: 0, status: 'skipped', skipReason: 'URL не вибрано для поглибленої перевірки шаблону; інвентаризацію враховано.', sources: ['sitemap'], discoveredAt: 2, updatedAt: 2, attempts: 0 },
        ],
      },
      templateAudit: { phase: 'discovery', plan, discoveryMaxPages: 25, fullAuditMaxPages: 500 },
    };
    const workerResult = {
      express: 'idle',
      full: 'queued',
      provisionalReports: 0,
      finalReports: 0,
    };

    mocks.createPostgresClient.mockReturnValue(client);
    mocks.checkDomainVersions.mockResolvedValue({
      domain: 'example.com',
      primaryUrl: root,
      suggestedPrimaryUrl: root,
      ready: true,
      duplicateHosts: false,
      requiresPrimaryChoice: false,
      probes: [],
      warnings: [],
      issues: [],
    });
    mocks.initializeCrawl.mockResolvedValue(initialState);
    mocks.createTemplateAuditPlan.mockReturnValue(plan);
    mocks.createPostgresCrawlSessionRepository.mockReturnValue({ marker: 'sessions' });
    mocks.createPostgresCrawlSessionJobRepositories.mockReturnValue({ full: fullQueue, express: { kind: 'express' } });
    mocks.enqueueCrawlSession.mockResolvedValue({ job: {}, state: {} });
    mocks.executeCrawlSessionWorkersOnce.mockResolvedValue(workerResult);

    const response = await POST(request({ siteUrl: root, auditType: 'template_deep' }));
    const payload = await response.json() as { status: string; templateAudit: { selectedUrlCount: number } };

    expect(response.status).toBe(202);
    expect(payload.status).toBe('running');
    expect(payload.templateAudit).toMatchObject({ inventoryUrlCount: 1006, selectedUrlCount: 1, templateCount: 2 });
    expect(mocks.validateSitemapPageLimit).not.toHaveBeenCalled();
    expect(mocks.initializeCrawl).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'combined',
      templateDeepAudit: true,
      followRelationshipTargets: true,
      allowExpressFallback: false,
    }));
    expect(mocks.enqueueCrawlSession).toHaveBeenCalledTimes(1);
    const enqueueArgs = mocks.enqueueCrawlSession.mock.calls[0]?.[1];
    const persistedState = await enqueueArgs?.initialize?.(enqueueArgs.crawlOptions);
    expect(persistedState.templateAudit).toMatchObject({
      phase: 'discovery',
      discoveryMaxPages: 25,
      fullAuditMaxPages: 500,
    });
    expect(persistedState.queueSnapshot.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: root, status: 'queued' }),
      expect.objectContaining({ url: about, status: 'skipped', skipReason: expect.any(String) }),
    ]));
    expect(client.end).toHaveBeenCalled();
  });

  it('keeps missing-robots-and-sitemap audits Express-bounded without creating a second crawl session', async () => {
    const projectId = '11000000-0000-4000-8000-000000000002';
    const txUnsafe = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: projectId }])
      .mockResolvedValueOnce([]);
    const clientUnsafe = vi.fn().mockResolvedValue([{ status: 'running' }]);
    const begin = vi.fn(async (callback: (tx: { unsafe: typeof txUnsafe }) => Promise<void>) =>
      callback({ unsafe: txUnsafe }));
    const client = { begin, unsafe: clientUnsafe, end: vi.fn().mockResolvedValue(undefined) };
    const fullQueue = { kind: 'full' };
    const expressQueue = { kind: 'express' };
    const boundedState = {
      auditScope: {
        kind: 'express',
        reason: 'robots_missing_and_sitemap_missing',
        maxPages: 25,
        maxDepth: 1,
        selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
        message: 'Express-only scope',
      },
      options: { maxPages: 25, maxDepth: 1 },
      sitemap: null,
    };
    const workerResult = {
      express: 'idle',
      full: 'completed',
      provisionalReports: 0,
      finalReports: 1,
    };

    mocks.createPostgresClient.mockReturnValue(client);
    mocks.checkDomainVersions.mockResolvedValue({
      domain: 'example.com',
      primaryUrl: 'https://example.com/',
      suggestedPrimaryUrl: 'https://example.com/',
      ready: true,
      duplicateHosts: false,
      requiresPrimaryChoice: false,
      probes: [],
      warnings: [],
      issues: [],
    });
    mocks.initializeCrawl.mockResolvedValueOnce(boundedState);
    mocks.createPostgresCrawlSessionRepository.mockReturnValue({ marker: 'sessions' });
    mocks.createPostgresCrawlSessionJobRepositories.mockReturnValue({ full: fullQueue, express: expressQueue });
    mocks.enqueueCrawlSession.mockResolvedValue({ job: {}, state: {} });
    mocks.executeCrawlSessionWorkersOnce.mockResolvedValue(workerResult);

    const response = await POST(request({ siteUrl: 'https://example.com/' }));
    const payload = await response.json() as {
      auditId: string;
      auditScope: { reason: string; maxPages: number; maxDepth: number };
    };

    expect(response.status).toBe(202);
    expect(payload.auditScope).toMatchObject({ reason: 'robots_missing_and_sitemap_missing', maxPages: 25, maxDepth: 1 });
    expect(mocks.initializeCrawl).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueCrawlSession).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueCrawlSession).toHaveBeenCalledWith(fullQueue, expect.objectContaining({
      auditId: payload.auditId,
      crawlOptions: expect.objectContaining({ allowExpressFallback: false }),
      initialize: expect.any(Function),
    }));
    const enqueueArgs = mocks.enqueueCrawlSession.mock.calls[0]?.[1];
    await expect(enqueueArgs?.initialize?.(enqueueArgs.crawlOptions)).resolves.toBe(boundedState);
    expect(mocks.executeCrawlSessionWorkersOnce).toHaveBeenCalledWith(client);
    expect(client.end).toHaveBeenCalled();
  });
});
