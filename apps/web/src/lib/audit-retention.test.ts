import { describe, expect, it, vi } from 'vitest';
import { AUDIT_RETENTION, pruneAuditHistory } from './audit-retention';
type RetentionClient = Parameters<typeof pruneAuditHistory>[0];

function fakeClient(options?: { projects?: string[]; candidates?: string[] }) {
  const projects = options?.projects ?? ['project-1'];
  const candidates = options?.candidates ?? ['audit-old'];
  const txUnsafe = vi.fn(async (query: string, _params?: unknown[]) => {
    if (query.includes('SELECT id FROM projects')) return [{ id: 'project-1' }];
    if (query.includes('WITH ranked')) return candidates.map((id) => ({ id }));
    if (query.includes('DELETE FROM audits')) return candidates.map((id) => ({ id }));
    return [];
  });
  const tx = { unsafe: txUnsafe };
  const begin = vi.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx));
  const unsafe = vi.fn(async () => projects.map((id) => ({ id })));
  return {
    client: { unsafe, begin } as unknown as RetentionClient,
    unsafe,
    begin,
    txUnsafe,
  };
}

describe('pruneAuditHistory', () => {
  it('uses the approved bounded retention defaults', () => {
    expect(AUDIT_RETENTION).toMatchObject({
      completedMaxCount: 5,
      completedMaxAgeDays: 30,
      terminalFailureHours: 24,
      projectBatchSize: 20,
      auditBatchSizePerProject: 100,
    });
  });

  it('locks a project, clears restrictive references, and deletes only selected audit IDs transactionally', async () => {
    const fake = fakeClient({ projects: ['project-1'], candidates: ['audit-old', 'audit-failed'] });
    const result = await pruneAuditHistory(fake.client, new Date('2026-12-22T12:00:00.000Z'));

    expect(result).toEqual({ projectsScanned: 1, auditsDeleted: 2 });
    expect(fake.begin).toHaveBeenCalledOnce();
    expect(fake.txUnsafe.mock.calls[0]?.[0]).toContain('FOR UPDATE');
    const statements = fake.txUnsafe.mock.calls.map(([query]) => query);
    expect(statements.some((query) => query.includes('UPDATE links'))).toBe(true);
    expect(statements.some((query) => query.includes('UPDATE check_results'))).toBe(true);
    expect(statements.some((query) => query.includes('UPDATE sitemap_entries'))).toBe(true);
    expect(statements.some((query) => query.includes('UPDATE crawl_session_pages'))).toBe(true);
    expect(statements.at(-1)).toContain('DELETE FROM audits WHERE id=ANY($1::uuid[])');
    expect(fake.txUnsafe.mock.calls.at(-1)?.[1]).toEqual([['audit-old', 'audit-failed']]);
  });

  it('does not start a transaction when no projects need cleanup', async () => {
    const fake = fakeClient({ projects: [] });
    const result = await pruneAuditHistory(fake.client);
    expect(result).toEqual({ projectsScanned: 0, auditsDeleted: 0 });
    expect(fake.begin).not.toHaveBeenCalled();
  });

  it('rejects an invalid clock before querying the database', async () => {
    const fake = fakeClient();
    await expect(pruneAuditHistory(fake.client, new Date(Number.NaN))).rejects.toThrow('now must be a valid date');
    expect(fake.unsafe).not.toHaveBeenCalled();
  });
});
