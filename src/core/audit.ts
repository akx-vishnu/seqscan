import { usesIndex } from './plan'
import type { AuditFinding, IndexInfo, PlanNode, Schema } from './types'

const samePredicate = (a: IndexInfo, b: IndexInfo) => (a.predicate ?? '') === (b.predicate ?? '')

/** Existing indexes that cost writes without earning their keep. */
export function auditIndexes(schema: Schema, plans: PlanNode[]): AuditFinding[] {
  const out: AuditFinding[] = []
  const flagged = new Set<string>()
  const btree = schema.indexes.filter((i) => i.method === 'btree')
  for (const index of btree) {
    if (index.primary || index.unique) continue
    const cover = btree.find(
      (other) =>
        other !== index &&
        !flagged.has(other.name) &&
        other.table === index.table &&
        samePredicate(index, other) &&
        index.keys.every((k, i) => other.keys[i] === k),
    )
    if (!cover) continue
    const duplicate = cover.keys.length === index.keys.length
    flagged.add(index.name)
    out.push({
      index: index.name,
      table: index.table,
      kind: duplicate ? 'duplicate' : 'redundant-prefix',
      detail: duplicate
        ? `Same columns as ${cover.name}.`
        : `${cover.name} starts with the same columns, so it can serve these lookups.`,
    })
  }
  for (const index of schema.indexes) {
    if (index.primary || index.unique || flagged.has(index.name)) continue
    if (!plans.some((p) => usesIndex(p, index.name))) {
      out.push({
        index: index.name,
        table: index.table,
        kind: 'unused',
        detail: 'None of these queries use it. Check production statistics before dropping it.',
      })
    }
  }
  return out
}
