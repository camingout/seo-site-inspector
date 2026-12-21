import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPostgresClient: vi.fn(),
  unsafe: vi.fn(),
  end: vi.fn(),
}));

vi.mock('@seo-inspector/database', () => ({
  createPostgresClient: mocks.createPostgresClient,
}));

import { GET } from './route.js';

const auditId = '22000000-0000-4000-8000-000000000001';

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: auditId,
    start_url: 'https://example.com/',
    mode: 'combined',
    status: 'running',
    created_at: '2026-12-21T12:00:00.000Z',
    started_at: '2026-12-21T12:00:00.000Z',
    completed_at: null,
    total_urls: 0,
    completed_urls: 0,
    skipped_urls: 0,
    failed_urls: 0,
    discovered_urls: 0,
    queued_urls: 0,
    processing_urls: 0,
    total_batches: 0,
    completed_batches: 0,
    queued_batches: 0,
    processing_batches: 0,
    failed_batches: 0,
    valid_sitemap_entries: 0,
    invalid_sitemap_entries: 0,
    has_final_report: false,
    has_sessions: true,
    has_provisional_report: false,
    provisional_generated_at: null,
    ...overrides,
  };
}

function session(kind: 'express' | 'full', status: string, overrides: Record<string, unknown> = {}) {
  return {
    id: kind === 'express'
      ? '33000000-0000-4000-8000-000000000001'
      : '44000000-0000-4000-8000-000000000001',
    kind,
    status,
    started_at: '2026-12-21T12:00:00.000Z',
    completed_at: null,
    error_message: null,
    total_urls: kind === 'express' ? 12 : 500,
    completed_urls: kind === 'express' ? 12 : 20,
    skipped_urls: 0,
    failed_urls: 0,
    discovered_urls: 0,
    queued_urls: kind === 'express' ? 0 : 480,
    processing_urls: 0,
    total_batches: 1,
    completed_batches: kind === 'express' ? 1 : 0,
    queued_batches: kind === 'express' ? 0 : 1,
    processing_batches: 0,
    failed_batches: 0,
    ...overrides,
  };
}

function request(id = auditId) {
  return new Request(`https://inspector.example/api/audits/${id}`);
}

describe('GET /api/audits/[auditId] session progress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createPostgresClient.mockReturnValue({
      unsafe: mocks.unsafe,
      end: mocks.end,
    });
    mocks.end.mockResolvedValue(undefined);
  });

  it('exposes the provisional Express report while the independent Full session continues', async () => {
    mocks.unsafe
      .mockResolvedValueOnce([auditRow({
        has_provisional_report: true,
        provisional_generated_at: '2026-12-21T12:05:00.000Z',
      })])
      .mockResolvedValueOnce([session('full', 'running'), session('express', 'completed')]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.audit.status).toBe('running');
    expect(payload.hasReport).toBe(true);
    expect(payload.reportKind).toBe('provisional_express');
    expect(payload.reportGeneratedAt).toBe('2026-12-21T12:05:00.000Z');
    expect(payload.sessions.express.status).toBe('completed');
    expect(payload.sessions.full.status).toBe('running');
    expect(payload.sessions.full.progress.total).toBe(500);
    expect(payload.sessions.full.progress.processed).toBe(20);
    expect(mocks.end).toHaveBeenCalled();
  });

  it('switches the primary report and progress to Full after finalization', async () => {
    mocks.unsafe
      .mockResolvedValueOnce([auditRow({
        status: 'completed',
        completed_at: '2026-12-21T12:10:00.000Z',
        has_final_report: true,
        has_provisional_report: true,
      })])
      .mockResolvedValueOnce([
        session('full', 'completed', {
          completed_at: '2026-12-21T12:10:00.000Z',
          completed_urls: 450,
          queued_urls: 0,
          completed_batches: 20,
          queued_batches: 0,
          total_batches: 20,
        }),
        session('express', 'completed'),
      ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.audit.status).toBe('completed');
    expect(payload.progress.percent).toBe(100);
    expect(payload.sessions.full.progress.percent).toBe(100);
    expect(payload.reportKind).toBe('final_full');
    expect(payload.reportGeneratedAt).toBe('2026-12-21T12:10:00.000Z');
  });

  it('retains the Express report indicator when Full fails', async () => {
    mocks.unsafe
      .mockResolvedValueOnce([auditRow({
        status: 'failed',
        has_provisional_report: true,
        provisional_generated_at: '2026-12-21T12:05:00.000Z',
      })])
      .mockResolvedValueOnce([
        session('full', 'failed', { error_message: 'Full crawl failed' }),
        session('express', 'completed'),
      ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.audit.status).toBe('failed');
    expect(payload.hasReport).toBe(true);
    expect(payload.reportKind).toBe('provisional_express');
    expect(payload.sessions.full.error).toBe('Full crawl failed');
    expect(payload.sessions.express.status).toBe('completed');
  });

  it('rejects malformed audit identifiers without querying the database', async () => {
    const response = await GET(request('not-a-uuid'), {
      params: Promise.resolve({ auditId: 'not-a-uuid' }),
    });

    expect(response.status).toBe(400);
    expect(mocks.unsafe).not.toHaveBeenCalled();
    expect(mocks.end).not.toHaveBeenCalled();
  });
});
