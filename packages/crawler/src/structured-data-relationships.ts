export type StructuredDataRelationshipKind = 'item_list' | 'breadcrumb';

export interface StructuredDataRelationship {
  kind: StructuredDataRelationshipKind;
  targetUrl: string;
  position: number | null;
  label: string | null;
  itemType: string | null;
  listType: 'ItemList' | 'BreadcrumbList';
  confidence: number;
  /** Extraction provenance; absent on legacy JSON-LD relationships. */
  source?: 'json_ld' | 'microdata' | 'rdfa' | 'dom';
}

type JsonRecord = Record<string, unknown>;

function records(value: unknown): JsonRecord[] {
  const output: JsonRecord[] = [];
  const seen = new Set<object>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object' || seen.has(node as object)) return;
    seen.add(node as object);
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const record = node as JsonRecord;
    output.push(record);
    // @graph is the common JSON-LD container for independently described
    // entities. Traverse all object-valued properties so references can be
    // resolved against graph nodes regardless of their declaration order.
    for (const [key, child] of Object.entries(record)) {
      if (key !== '@context') visit(child);
    }
  };
  visit(value);
  return output;
}

function typeNames(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().replace(/[\\/#]+$/, '').split(/[\\/#:]/).filter(Boolean).at(-1)?.toLowerCase() ?? '')
    .filter(Boolean);
}

function canonicalNodeId(value: string, sourceUrl: string): string {
  try {
    // JSON-LD node identifiers are URI references. Keep fragments here:
    // #category and #home identify distinct graph nodes, not crawl targets.
    return new URL(value, sourceUrl).toString();
  } catch {
    return value;
  }
}

function resolveReference(value: unknown, byId: Map<string, JsonRecord>, sourceUrl: string): unknown {
  if (typeof value === 'string') return byId.get(canonicalNodeId(value, sourceUrl)) ?? value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as JsonRecord;
  const id = typeof record['@id'] === 'string' ? record['@id'] : null;
  if (id) {
    const resolved = byId.get(canonicalNodeId(id, sourceUrl));
    // A compact @id-only object is a graph reference. Prefer the full graph
    // node, but leave richer inline objects intact.
    if (resolved && Object.keys(record).filter((key) => key !== '@id').length === 0) return resolved;
  }
  return record;
}

function webUrl(value: unknown, sourceUrl: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value, sourceUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function itemType(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const names = typeNames((value as JsonRecord)['@type']);
  return names[0] ?? null;
}

/**
 * Extracts navigational relationships from JSON-LD without treating nested
 * entities as the primary type of the source page. ItemList points to children;
 * BreadcrumbList points to hierarchy/ancestor pages.
 */
export function extractStructuredDataRelationships(
  jsonLd: readonly { parsed: unknown | null; valid: boolean }[],
  sourceUrl: string,
): StructuredDataRelationship[] {
  const allRecords = jsonLd.filter((block) => block.valid).flatMap((block) => records(block.parsed));
  const byId = new Map<string, JsonRecord>();
  for (const record of allRecords) {
    if (typeof record['@id'] !== 'string') continue;
    const id = canonicalNodeId(record['@id'], sourceUrl);
    const existing = byId.get(id);
    // JSON-LD graph references are often revisited as tiny { "@id": ... }
    // objects after the full node declaration. Never let those stubs replace
    // the richer node that carries url/name/type properties.
    const existingFields = existing ? Object.keys(existing).filter((key) => key !== '@id').length : -1;
    const candidateFields = Object.keys(record).filter((key) => key !== '@id').length;
    if (!existing || candidateFields > existingFields) byId.set(id, record);
  }

  let normalizedSourceUrl = sourceUrl;
  try {
    const parsedSource = new URL(sourceUrl);
    parsedSource.searchParams.sort();
    parsedSource.hash = '';
    normalizedSourceUrl = parsedSource.toString();
  } catch {
    // Keep the supplied source URL; malformed source URLs are rejected upstream.
  }

  const relationships = new Map<string, StructuredDataRelationship>();
  for (const list of allRecords) {
    const types = typeNames(list['@type']);
    const listType = types.includes('itemlist') ? 'ItemList'
      : types.includes('breadcrumblist') ? 'BreadcrumbList' : null;
    if (!listType || !Array.isArray(list['itemListElement'])) continue;

    const kind: StructuredDataRelationshipKind = listType === 'ItemList' ? 'item_list' : 'breadcrumb';
    const confidence = kind === 'item_list' ? 0.92 : 0.96;
    for (const [index, rawEntry] of list['itemListElement'].entries()) {
      const entry = resolveReference(rawEntry, byId, sourceUrl);
      const entryRecord = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as JsonRecord : null;
      const rawItem = entryRecord && 'item' in entryRecord
        ? resolveReference(entryRecord.item, byId, sourceUrl) : entry;
      const item = rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem)
        ? rawItem as JsonRecord : null;
      const positionValue = entryRecord?.position;
      const position = typeof positionValue === 'number' && Number.isFinite(positionValue)
        ? positionValue : index + 1;
      const candidates = [
        entryRecord?.url,
        item?.url,
        item?.['@id'],
        item?.mainEntityOfPage,
        typeof rawItem === 'string' ? rawItem : null,
      ];
      let targetUrl: string | null = null;
      for (const candidate of candidates) {
        const resolvedCandidate = resolveReference(candidate, byId, sourceUrl);
        const candidateUrl = resolvedCandidate && typeof resolvedCandidate === 'object' && !Array.isArray(resolvedCandidate)
          ? (resolvedCandidate as JsonRecord).url ?? (resolvedCandidate as JsonRecord)['@id']
          : resolvedCandidate;
        targetUrl = webUrl(candidateUrl, sourceUrl);
        if (targetUrl) break;
      }
      if (!targetUrl) continue;
      let normalized: string;
      try {
        const parsed = new URL(targetUrl);
        parsed.searchParams.sort();
        parsed.hash = '';
        normalized = parsed.toString();
      } catch {
        continue;
      }
      if (normalized === normalizedSourceUrl) continue;
      const labelValue = item?.name ?? entryRecord?.name;
      const relationship: StructuredDataRelationship = {
        kind,
        targetUrl: normalized,
        position,
        label: typeof labelValue === 'string' && labelValue.trim() ? labelValue.trim() : null,
        itemType: itemType(item),
        listType,
        confidence,
      };
      const key = `${kind}:${normalized}`;
      const previous = relationships.get(key);
      if (!previous || (relationship.position ?? Infinity) < (previous.position ?? Infinity)) {
        relationships.set(key, relationship);
      }
    }
  }
  return [...relationships.values()].sort((a, b) =>
    a.kind.localeCompare(b.kind) || (a.position ?? Infinity) - (b.position ?? Infinity) || a.targetUrl.localeCompare(b.targetUrl),
  );
}
