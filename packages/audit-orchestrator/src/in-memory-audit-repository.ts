import type { AuditRecord, AuditRecordPatch, AuditRepository } from './types.js';

function cloneRecord(record: AuditRecord): AuditRecord {
  return structuredClone(record);
}

/** Development/test adapter. Replace with a durable repository before production use. */
export class InMemoryAuditRepository implements AuditRepository {
  private readonly records = new Map<string, AuditRecord>();

  async create(record: AuditRecord): Promise<void> {
    if (this.records.has(record.id)) throw new Error(`Audit already exists: ${record.id}`);
    this.records.set(record.id, cloneRecord(record));
  }

  async update(id: string, patch: AuditRecordPatch): Promise<AuditRecord> {
    const current = this.records.get(id);
    if (!current) throw new Error(`Audit not found: ${id}`);
    const updated = { ...current, ...structuredClone(patch) };
    this.records.set(id, updated);
    return cloneRecord(updated);
  }

  async get(id: string): Promise<AuditRecord | null> {
    const record = this.records.get(id);
    return record ? cloneRecord(record) : null;
  }
}
