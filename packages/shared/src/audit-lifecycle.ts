import { z } from 'zod';

export const crawlSessionKindSchema = z.enum(['express', 'full']);
export type CrawlSessionKind = z.infer<typeof crawlSessionKindSchema>;

export const crawlSessionStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type CrawlSessionStatus = z.infer<typeof crawlSessionStatusSchema>;

export const auditReportKindSchema = z.enum(['provisional_express', 'final_full']);
export type AuditReportKind = z.infer<typeof auditReportKindSchema>;

export const auditLifecycleInputSchema = z.object({
  expressStatus: crawlSessionStatusSchema.nullable(),
  fullStatus: crawlSessionStatusSchema,
  provisionalReportAvailable: z.boolean(),
  finalReportAvailable: z.boolean(),
});
export type AuditLifecycleInput = z.infer<typeof auditLifecycleInputSchema>;

export const auditLifecycleSchema = z.object({
  parentStatus: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
  primaryReportKind: auditReportKindSchema.nullable(),
  provisionalReportAvailable: z.boolean(),
  finalReportAvailable: z.boolean(),
});
export type AuditLifecycle = z.infer<typeof auditLifecycleSchema>;

/**
 * Derives the user-facing audit state from independent crawl-session states.
 *
 * The Full session owns the parent audit lifecycle. Express can provide a
 * provisional report, but can never complete, fail, or downgrade the parent.
 * A completed Full session is not user-visible as completed until its final
 * report has been durably persisted.
 */
export function deriveAuditLifecycle(input: AuditLifecycleInput): AuditLifecycle {
  const parsed = auditLifecycleInputSchema.parse(input);

  let parentStatus: AuditLifecycle['parentStatus'];
  switch (parsed.fullStatus) {
    case 'queued':
      // Once a Full session exists, the parent audit has been accepted and is active.
      parentStatus = 'running';
      break;
    case 'running':
      parentStatus = 'running';
      break;
    case 'completed':
      parentStatus = parsed.finalReportAvailable ? 'completed' : 'running';
      break;
    case 'failed':
      parentStatus = 'failed';
      break;
    case 'cancelled':
      parentStatus = 'cancelled';
      break;
  }

  const primaryReportKind: AuditReportKind | null = parsed.finalReportAvailable
    ? 'final_full'
    : parsed.provisionalReportAvailable
      ? 'provisional_express'
      : null;

  return auditLifecycleSchema.parse({
    parentStatus,
    primaryReportKind,
    provisionalReportAvailable: parsed.provisionalReportAvailable,
    finalReportAvailable: parsed.finalReportAvailable,
  });
}
