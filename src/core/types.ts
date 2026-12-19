/** Minimal database surface the engine needs. PGlite satisfies it in the worker and in tests. */
export interface Db {
  exec(sql: string): Promise<unknown>
  query<T = Record<string, unknown>>(sql: string): Promise<{ rows: T[] }>
}

export interface Column {
  name: string
  /** Type as printed by format_type, e.g. "character varying(20)". */
  type: string
  notNull: boolean
  /** True for serial and identity columns: the database assigns the value. */
  generated: boolean
  enumValues: string[]
  /** Values allowed by an IN-list CHECK constraint. */
  allowed: string[]
}

export interface ForeignKey {
  column: string
  refTable: string
  refColumn: string
}

export interface IndexInfo {
  name: string
  table: string
  /** Column names or expressions, in index order. */
  keys: string[]
  unique: boolean
  primary: boolean
  predicate: string | null
  method: string
}

export interface Table {
  name: string
  columns: Column[]
  foreignKeys: ForeignKey[]
  /** Column sets that must be unique (primary key and unique indexes). */
  uniqueSets: string[][]
}

export interface Schema {
  tables: Table[]
  indexes: IndexInfo[]
}

export interface PlanNode {
  type: string
  relation?: string
  alias?: string
  indexName?: string
  filter?: string
  indexCond?: string
  joinCond?: string
  sortKey?: string[]
  groupKey?: string[]
  output?: string[]
  estimatedRows: number
  actualRows?: number
  loops?: number
  totalTimeMs?: number
  cost: number
  rowsRemoved?: number
  buffers: number
  children: PlanNode[]
}

export interface Query {
  id: string
  label: string
  sql: string
  /** How often this query runs relative to the others. */
  weight: number
}

export interface Candidate {
  name: string
  table: string
  keys: string[]
  include: string[]
  where: string | null
  reason: string
}

export interface Measurement {
  timeMs: number
  buffers: number
  cost: number
  plan: PlanNode
}

export interface Recommendation {
  candidate: Candidate
  sql: string
  sizeBytes: number
  /** Extra time per 1,000 inserted rows. */
  writeCostMs: number
  /** Share of the final workload's time that would come back without this index. */
  gain: number
  helps: { queryId: string; beforeMs: number; afterMs: number; beforeBuffers: number; afterBuffers: number }[]
}

export interface Rejected {
  candidate: Candidate
  why: string
}

export interface AuditFinding {
  index: string
  table: string
  kind: 'duplicate' | 'redundant-prefix' | 'unused'
  detail: string
}

export interface QueryResult {
  query: Query
  before: Measurement
  after: Measurement
}

export interface Report {
  rowCounts: { table: string; rows: number }[]
  queries: QueryResult[]
  recommendations: Recommendation[]
  rejected: Rejected[]
  audit: AuditFinding[]
  beforeMs: number
  afterMs: number
  beforeBuffers: number
  afterBuffers: number
  elapsedMs: number
}
