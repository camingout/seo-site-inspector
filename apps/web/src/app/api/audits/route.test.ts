import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPostgresClient: vi.fn(),
  checkDomainVersions: vi.fn(),
  executeAuditWorkerOnce: vi.fn(),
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
