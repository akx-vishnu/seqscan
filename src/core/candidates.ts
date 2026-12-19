import { parseCondition, parseRef, type ColumnRef, type Predicate } from './conditions'
import { walk } from './plan'
import { ident, literal } from './sql'
import type { Candidate, PlanNode, Schema } from './types'

export interface SortColumn {
  ref: ColumnRef
  desc: boolean
}

export interface TableAccess {
  table: string
  alias: string
  predicates: Predicate[]
  joinColumns: string[]
  sort: SortColumn[]
  /** Columns of this table the query reads. */
  columns: string[]
}

/** Work out, from one plan, how each table is filtered, joined and sorted. */
export function analyzeAccess(plan: PlanNode): TableAccess[] {
  const byAlias = new Map<string, TableAccess>()
  const nodes = [...walk(plan)]
  for (const n of nodes) {
    if (n.relation && n.alias) {
      byAlias.set(n.alias, {
        table: n.relation,
        alias: n.alias,
        predicates: [],
        joinColumns: [],
        sort: [],
        columns: [],
      })
    }
  }
  const seen = new Set<string>()
  for (const n of nodes) {
    for (const condition of [n.filter, n.indexCond, n.joinCond]) {
      if (!condition) continue
      const { predicates, joins } = parseCondition(condition)
      for (const p of predicates) {
        const key = `${p.ref.alias}.${p.ref.column}.${p.op}.${p.values.join()}`
        if (!seen.has(key)) byAlias.get(p.ref.alias)?.predicates.push(p)
        seen.add(key)
      }
      for (const j of joins) {
        for (const ref of [j.left, j.right]) {
          const access = byAlias.get(ref.alias)
          if (access && !ref.fn && !access.joinColumns.includes(ref.column)) access.joinColumns.push(ref.column)
        }
      }
    }
    if (n.sortKey) {
      const sort = n.sortKey.map((k): SortColumn | null => {
        const m = /^(.*?)( DESC)?( NULLS (FIRST|LAST))?$/.exec(k)
        const ref = m && parseRef(m[1])
        return ref && !ref.fn ? { ref, desc: Boolean(m?.[2]) } : null
      })
      // Only a sort on columns of a single table can be served by that table's index.
      const alias = sort[0]?.ref.alias
      if (alias && sort.every((s) => s?.ref.alias === alias)) {
        const access = byAlias.get(alias)
        if (access && access.sort.length === 0) access.sort = sort as SortColumn[]
      }
    }
  }
  collectColumns(nodes, plan, byAlias)
  return [...byAlias.values()]
}

/**
 * Columns the query really reads. A scan's own Output can list every column of the
 * table, so it only counts when the scan is the root of the plan.
 */
function collectColumns(nodes: PlanNode[], root: PlanNode, byAlias: Map<string, TableAccess>) {
  const text = nodes
    .flatMap((n) => [
      n.filter,
      n.indexCond,
      n.joinCond,
      ...(n.sortKey ?? []),
      ...(n.groupKey ?? []),
      ...(!n.relation || n === root ? (n.output ?? []) : []),
    ])
    .join(' ')
    .replace(/'(?:[^']|'')*'/g, "''")
  const refs = /(?<![\w."])("[^"]+"|[a-z_][a-z0-9_$]*)\.("[^"]+"|[a-z_][a-z0-9_$]*)/gi
  for (const [, alias, column] of text.matchAll(refs)) {
    addColumn(byAlias.get(alias.replaceAll('"', '')), column)
  }
  // With a single table, Postgres prints the output columns without the alias.
  const [only, ...others] = byAlias.values()
  if (!only || others.length) return
  const output = nodes
    .flatMap((n) => (!n.relation || n === root ? (n.output ?? []) : []))
    .join(' ')
    .replace(/'(?:[^']|'')*'|::[a-z_ ]+/gi, ' ')
  // Function names and qualified references are skipped. Words that are not columns are dropped later.
  for (const [, column] of output.matchAll(/(?<![\w."])("[^"]+"|[a-z_][a-z0-9_$]*)(?![\w$.(])/gi)) {
    addColumn(only, column)
  }
}

function addColumn(access: TableAccess | undefined, column: string) {
  const name = column.replaceAll('"', '')
  if (access && !access.columns.includes(name)) access.columns.push(name)
}

export function candidateName(table: string, keys: string[], where: string | null): string {
  const parts = [table, ...keys, ...(where ? ['where', where] : [])]
  const base = `idx_${parts.join('_')}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+$/, '')
  if (base.length <= 60) return base
  let hash = 0
  for (const c of parts.join('|')) hash = (hash * 31 + c.charCodeAt(0)) >>> 0
  return `${base.slice(0, 52)}_${hash.toString(36)}`
}

const isEquality = (p: Predicate) => p.op === 'eq' || p.op === 'in' || p.op === 'isnull'
const columnOf = (key: string) => key.replace(/ DESC$/, '')

/** Propose B-tree (and GIN) indexes for the way one query touches its tables. */
export function proposeCandidates(access: TableAccess[], schema: Schema): Candidate[] {
  const out: Candidate[] = []
  for (const a of access) {
    const table = schema.tables.find((t) => t.name === a.table)
    if (!table) continue
    const add = (keys: string[], reason: string, extra: { where?: string; include?: string[] } = {}) => {
      if (keys.length === 0 || keys.length > 4) return
      const where = extra.where ?? null
      const include = extra.include ?? []
      const named = include.length ? [...keys, 'covering'] : keys
      out.push({ name: candidateName(a.table, named, where), table: a.table, keys, include, where, reason })
    }
    const key = (ref: ColumnRef) => (ref.fn ? `${ref.fn}(${ident(ref.column)})` : ident(ref.column))
    const unique = (list: string[]) => [...new Set(list)]
    const equality = unique(a.predicates.filter(isEquality).map((p) => key(p.ref)))
    const range = unique(a.predicates.filter((p) => p.op === 'range').map((p) => key(p.ref)))
    const sort = a.sort.map((s) => `${ident(s.ref.column)}${s.desc ? ' DESC' : ''}`)

    for (const p of a.predicates) {
      if (p.op === 'prefix') add([`${key(p.ref)} text_pattern_ops`], `prefix match on ${p.ref.column}`)
      else add([key(p.ref)], `filter on ${p.ref.column}`)
    }
    for (const column of a.joinColumns) {
      const lead = ident(column)
      add([lead], `join on ${column}`)
      const rest = equality.filter((e) => e !== lead)
      if (rest.length) add([lead, ...rest], `join on ${column}, then filters`)
      if (range.length && range[0] !== lead) add([lead, range[0]], `join on ${column}, then a range`)
    }
    if (equality.length > 1) add(equality, 'combined equality filters')
    if (equality.length && range.length) {
      add([...equality.filter((e) => e !== range[0]), range[0]], 'equality columns first, then the range')
    }
    if (sort.length) {
      const leading = equality.filter((e) => !sort.some((s) => columnOf(s) === e))
      add([...leading, ...sort], leading.length ? 'filters, then sort order' : 'returns rows already sorted')
    }

    // Partial index: a constant equality on a column with few values narrows the index.
    for (const p of a.predicates) {
      const column = table.columns.find((c) => c.name === p.ref.column)
      if (!column || p.ref.fn || p.values.length !== 1 || p.op !== 'eq') continue
      if (!column.enumValues.length && !column.allowed.length && column.type !== 'boolean') continue
      const where = `${ident(column.name)} = ${literal(p.values[0])}`
      const rest = [...equality.filter((e) => e !== ident(column.name)), ...range.slice(0, 1)]
      const keys = sort.length ? [...rest.filter((r) => !sort.some((s) => columnOf(s) === r)), ...sort] : rest
      add(keys.length ? keys : [ident(column.name)], `only indexes rows where ${where}`, { where })
    }

    // Covering index: the lookup columns plus the few others the query reads.
    const lead = equality.length ? equality : a.joinColumns.slice(0, 1).map(ident)
    const real = a.columns.filter((c) => table.columns.some((t) => t.name === c))
    const extra = real.map(ident).filter((c) => !lead.includes(c))
    if (lead.length && extra.length >= 1 && extra.length <= 3) {
      add(lead, `covers ${extra.join(', ')}, so the table need not be read`, { include: extra })
    }
  }
  return dedupe(out, schema)
}

export const signature = (c: Pick<Candidate, 'table' | 'keys' | 'include' | 'where'>): string =>
  `${c.table}|${c.keys.join(',')}|${c.include.join(',')}|${c.where ?? ''}`.toLowerCase()

/** Drop repeats and indexes the schema already has. */
export function dedupe(candidates: Candidate[], schema: Schema): Candidate[] {
  const seen = new Set(
    schema.indexes.map((i) => signature({ table: i.table, keys: i.keys, include: [], where: i.predicate })),
  )
  return candidates.filter((c) => {
    const s = signature(c)
    if (seen.has(s)) return false
    seen.add(s)
    return true
  })
}

export function createIndexSql(c: Candidate, schema: Schema, concurrently = false): string {
  const table = schema.tables.find((t) => t.name === c.table)
  const column = table?.columns.find((x) => ident(x.name) === c.keys[0])
  const gin = c.keys.length === 1 && (column?.type.endsWith('[]') || column?.type === 'jsonb')
  const keys = c.keys.map((k) => (/^(lower|upper|date)\(/.test(k) ? `(${k})` : k)).join(', ')
  return (
    `CREATE INDEX ${concurrently ? 'CONCURRENTLY ' : ''}${ident(c.name)} ON ${ident(c.table)}` +
    `${gin ? ' USING gin' : ''} (${keys})` +
    (c.include.length ? ` INCLUDE (${c.include.join(', ')})` : '') +
    (c.where ? ` WHERE ${c.where}` : '') +
    ';'
  )
}
