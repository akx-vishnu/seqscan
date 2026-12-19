import type { PlanNode } from './types'

type Raw = Record<string, unknown>

const num = (v: unknown) => (typeof v === 'number' ? v : undefined)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

export function toPlanNode(raw: Raw): PlanNode {
  const loops = num(raw['Actual Loops'])
  const time = num(raw['Actual Total Time'])
  return {
    type: String(raw['Node Type']),
    relation: str(raw['Relation Name']),
    alias: str(raw['Alias']),
    indexName: str(raw['Index Name']),
    filter: str(raw['Filter']),
    indexCond: str(raw['Index Cond']) ?? str(raw['Recheck Cond']),
    joinCond: str(raw['Hash Cond']) ?? str(raw['Merge Cond']) ?? str(raw['Join Filter']),
    sortKey: raw['Sort Key'] as string[] | undefined,
    groupKey: raw['Group Key'] as string[] | undefined,
    output: raw['Output'] as string[] | undefined,
    estimatedRows: num(raw['Plan Rows']) ?? 0,
    actualRows: num(raw['Actual Rows']),
    loops,
    totalTimeMs: time === undefined ? undefined : time * (loops ?? 1),
    cost: num(raw['Total Cost']) ?? 0,
    rowsRemoved: num(raw['Rows Removed by Filter']),
    buffers: (num(raw['Shared Hit Blocks']) ?? 0) + (num(raw['Shared Read Blocks']) ?? 0),
    children: ((raw['Plans'] as Raw[] | undefined) ?? []).map(toPlanNode),
  }
}

export function* walk(node: PlanNode): Generator<PlanNode> {
  yield node
  for (const child of node.children) yield* walk(child)
}

export const usesIndex = (plan: PlanNode, name: string): boolean => [...walk(plan)].some((n) => n.indexName === name)
