import { auditIndexes } from './audit'
import { analyzeAccess, createIndexSql, dedupe, proposeCandidates, type TableAccess } from './candidates'
import { addHint, insertOrder, insertSql, rowCounts, type Hints } from './datagen'
import { toPlanNode, usesIndex } from './plan'
import { readSchema } from './schema'
import { ident, literal, splitStatements } from './sql'
import type { Candidate, Db, Measurement, PlanNode, Query, Recommendation, Rejected, Report, Schema } from './types'

export interface Input {
  schemaSql: string
  queries: Query[]
  /** Rows in the largest tables. */
  scale: number
}

export interface Progress {
  phase: 'schema' | 'data' | 'baseline' | 'screen' | 'select' | 'finish'
  message: string
  done: number
  total: number
}

export interface Options {
  runs?: number
  onProgress?: (p: Progress) => void
  now?: () => number
}

/** An error the user can fix, with the place it came from. */
export class InputError extends Error {}

const MAX_CANDIDATES = 40
const MAX_PICKS = 6
/** A candidate must speed up some query by this share, or cut its page reads by BUFFER_GAIN. */
const TIME_GAIN = 0.15
const BUFFER_GAIN = 0.4
/** A further index must remove at least this share of the remaining workload time. */
const MIN_STEP = 0.03

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

type Raw = { Plan: Record<string, unknown>; 'Execution Time'?: number }

async function explain(db: Db, sql: string, analyze: boolean): Promise<Raw> {
  const options = analyze ? 'analyze, buffers, verbose, format json' : 'verbose, format json'
  const result = await db.query<{ 'QUERY PLAN': Raw[] | string }>(`explain (${options}) ${sql}`)
  const value = result.rows[0]['QUERY PLAN']
  return (typeof value === 'string' ? (JSON.parse(value) as Raw[]) : value)[0]
}

const planOf = async (db: Db, sql: string): Promise<PlanNode> => toPlanNode((await explain(db, sql, false)).Plan)

/** Run a statement several times and keep the median. Writes are rolled back. */
async function measure(db: Db, sql: string, runs: number): Promise<Measurement> {
  const times: number[] = []
  let plan: PlanNode | undefined
  for (let i = 0; i <= runs; i++) {
    await db.exec('begin')
    try {
      const raw = await explain(db, sql, true)
      // The first run only warms the cache.
      if (i === 0) continue
      times.push(raw['Execution Time'] ?? 0)
      plan = toPlanNode(raw.Plan)
    } finally {
      await db.exec('rollback')
    }
  }
  if (!plan) throw new Error('No measurement was taken.')
  return { timeMs: median(times), buffers: plan.buffers, cost: plan.cost, plan }
}

export function singleStatement(query: Query): string {
  const statements = splitStatements(query.sql)
  if (statements.length !== 1) throw new InputError(`${query.label}: enter exactly one statement.`)
  if (!/^\s*(select|with|update|delete)\b/i.test(statements[0])) {
    throw new InputError(`${query.label}: only SELECT, WITH, UPDATE and DELETE can be indexed.`)
  }
  if (/\$\d/.test(statements[0].replace(/'(?:[^']|'')*'|\$\$[\s\S]*?\$\$/g, ''))) {
    throw new InputError(`${query.label}: replace parameters such as $1 with an example value.`)
  }
  return statements[0]
}

async function loadSchema(db: Db, sql: string): Promise<Schema> {
  for (const statement of splitStatements(sql)) {
    try {
      await db.exec(statement)
    } catch (e) {
      const head = statement.split('\n')[0].slice(0, 60)
      throw new InputError(`Schema error at "${head}": ${message(e)}`)
    }
  }
  const schema = await readSchema(db)
  if (schema.tables.length === 0) throw new InputError('The schema needs at least one table in the public schema.')
  return schema
}

function collectHints(access: TableAccess[], hints: Hints) {
  for (const a of access) {
    for (const p of a.predicates) {
      for (const value of p.values) {
        if (p.op === 'eq' || p.op === 'in') addHint(hints, a.table, p.ref.column, value)
        else if (p.op === 'prefix') addHint(hints, a.table, p.ref.column, value, true)
      }
    }
  }
}

async function scalar(db: Db, sql: string): Promise<number> {
  return Number((await db.query<{ n: string }>(sql)).rows[0].n)
}
const indexSize = (db: Db, name: string) => scalar(db, `select pg_relation_size(${literal(ident(name))}) as n`)

/** Extra milliseconds per 1,000 inserted rows with the index, compared with it dropped. */
async function writeCost(db: Db, insert: string, index: string, now: () => number): Promise<number> {
  const samples = { kept: [] as number[], dropped: [] as number[] }
  try {
    // Alternate the two cases so drift affects both alike. The first round is a warm-up.
    for (let i = 0; i <= 5; i++) {
      for (const which of ['kept', 'dropped'] as const) {
        await db.exec('begin')
        try {
          if (which === 'dropped') await db.exec(`drop index ${ident(index)}`)
          const start = now()
          await db.exec(insert)
          if (i > 0) samples[which].push(now() - start)
        } finally {
          await db.exec('rollback')
        }
      }
    }
    return Math.max(0, median(samples.kept) - median(samples.dropped))
  } catch {
    // Some schemas reject extra rows (exclusion constraints, say). The advice still stands.
    return 0
  }
}

interface Trial {
  candidate: Candidate
  after: Map<string, Measurement>
  used: string[]
}

export async function advise(db: Db, input: Input, options: Options = {}): Promise<Report> {
  const { runs = 3, onProgress = () => {}, now = () => performance.now() } = options
  const started = now()
  const say = (phase: Progress['phase'], text: string, done = 0, total = 1) =>
    onProgress({ phase, message: text, done, total })

  if (input.queries.length === 0) throw new InputError('Add at least one query.')
  say('schema', 'Creating your schema')
  const schema = await loadSchema(db, input.schemaSql)

  // Plan on the empty tables first: the conditions tell us which values the data must contain.
  const hints: Hints = new Map()
  const statements = new Map<string, string>()
  const candidates: Candidate[] = []
  for (const q of input.queries) {
    const sql = singleStatement(q)
    statements.set(q.id, sql)
    let plan: PlanNode
    try {
      plan = await planOf(db, sql)
    } catch (e) {
      throw new InputError(`${q.label}: ${message(e)}`)
    }
    const access = analyzeAccess(plan)
    collectHints(access, hints)
    candidates.push(...proposeCandidates(access, schema))
  }

  const counts = rowCounts(schema, input.scale)
  const order = insertOrder(schema)
  for (const [i, table] of order.entries()) {
    const rows = counts.get(table.name) ?? input.scale
    say('data', `Generating ${rows.toLocaleString('en-US')} rows for ${table.name}`, i, order.length)
    try {
      await db.exec(insertSql(schema, table, rows, hints))
    } catch (e) {
      throw new InputError(
        `Could not generate rows for "${table.name}": ${message(e)}. A CHECK constraint or custom type may need to be relaxed in the sandbox schema.`,
      )
    }
  }
  await db.exec('vacuum analyze')

  const sqlOf = (q: Query) => statements.get(q.id) as string
  const baseline = new Map<string, Measurement>()
  for (const [i, q] of input.queries.entries()) {
    say('baseline', `Measuring "${q.label}"`, i, input.queries.length)
    try {
      baseline.set(q.id, await measure(db, sqlOf(q), runs))
    } catch (e) {
      throw new InputError(`${q.label}: ${message(e)}`)
    }
  }
  const at = (m: Map<string, Measurement>, id: string) => m.get(id) as Measurement

  const tablesOf = new Map(
    input.queries.map((q) => [q.id, new Set(analyzeAccess(at(baseline, q.id).plan).map((a) => a.table))]),
  )
  const create = async (c: Candidate) => {
    await db.exec(createIndexSql(c, schema))
    // Expression indexes only get statistics after ANALYZE.
    await db.exec(`analyze ${ident(c.table)}`)
  }
  const drop = (c: Candidate) => db.exec(`drop index if exists ${ident(c.name)}`)

  /** Build one index, measure the queries whose plan picks it up, then drop it. */
  const trial = async (c: Candidate): Promise<Trial> => {
    await create(c)
    const after = new Map<string, Measurement>()
    const used: string[] = []
    for (const q of input.queries) {
      if (!tablesOf.get(q.id)?.has(c.table) || !usesIndex(await planOf(db, sqlOf(q)), c.name)) continue
      const m = await measure(db, sqlOf(q), runs)
      if (!usesIndex(m.plan, c.name)) continue
      after.set(q.id, m)
      used.push(q.id)
    }
    await drop(c)
    return { candidate: c, after, used }
  }

  const total = (m: Map<string, Measurement>) =>
    input.queries.reduce((sum, q) => sum + q.weight * at(m, q.id).timeMs, 0)
  const weight = new Map(input.queries.map((q) => [q.id, q.weight]))
  const gainOf = (t: Trial, current: Map<string, Measurement>) =>
    t.used.reduce((sum, id) => sum + (weight.get(id) ?? 0) * (at(current, id).timeMs - at(t.after, id).timeMs), 0)
  const worthIt = (t: Trial, current: Map<string, Measurement>) =>
    t.used.some((id) => {
      const before = at(current, id)
      const after = at(t.after, id)
      const faster = 1 - after.timeMs / before.timeMs
      const fewer = before.buffers ? 1 - after.buffers / before.buffers : 0
      return faster >= TIME_GAIN || (fewer >= BUFFER_GAIN && faster > 0)
    })

  const rejected: Rejected[] = []
  const list = dedupe(candidates, schema).slice(0, MAX_CANDIDATES)
  let pool: Trial[] = []
  for (const [i, c] of list.entries()) {
    say('screen', `Building and testing ${c.name}`, i, list.length)
    let t: Trial
    try {
      t = await trial(c)
    } catch (e) {
      await drop(c)
      rejected.push({ candidate: c, why: `Postgres could not build it: ${message(e)}` })
      continue
    }
    if (t.used.length === 0) rejected.push({ candidate: c, why: 'The planner never used it.' })
    else if (!worthIt(t, baseline)) rejected.push({ candidate: c, why: 'Used, but not meaningfully faster.' })
    else pool.push(t)
  }

  const current = new Map(baseline)
  const picks: Candidate[] = []
  pool.sort((a, b) => gainOf(b, baseline) - gainOf(a, baseline))
  while (pool.length && picks.length < MAX_PICKS) {
    say('select', `Choosing index ${picks.length + 1}`, picks.length, MAX_PICKS)
    // Measure the contenders again, on top of the indexes already chosen.
    const round: (Trial & { gain: number; bytes: number })[] = []
    for (const t of pool.slice(0, 12)) {
      const again = picks.length ? await trial(t.candidate) : t
      if (!again.used.length || !worthIt(again, current)) continue
      await create(t.candidate)
      round.push({ ...again, gain: gainOf(again, current), bytes: await indexSize(db, t.candidate.name) })
      await drop(t.candidate)
    }
    const best = Math.max(0, ...round.map((t) => t.gain))
    if (best <= total(current) * MIN_STEP) break
    // Among near-equal winners, the smallest index wins.
    const winner = round.filter((t) => t.gain >= best * 0.95).sort((a, b) => a.bytes - b.bytes)[0]
    await create(winner.candidate)
    picks.push(winner.candidate)
    for (const [id, m] of winner.after) current.set(id, m)
    pool = pool.filter((t) => t.candidate !== winner.candidate)
  }

  say('finish', 'Measuring the final result')
  const after = new Map<string, Measurement>()
  for (const q of input.queries) after.set(q.id, await measure(db, sqlOf(q), runs))

  const helped = (c: Candidate) => input.queries.filter((q) => usesIndex(at(after, q.id).plan, c.name))
  const chosen = picks.filter((c) => helped(c).length > 0)
  for (const c of picks) {
    if (chosen.includes(c)) continue
    await drop(c)
    rejected.push({ candidate: c, why: 'Chosen at first, then replaced by a later index.' })
  }
  for (const t of pool) {
    rejected.push({ candidate: t.candidate, why: 'Helps on its own, but adds little next to the chosen indexes.' })
  }

  /** Share of the final workload's time that would come back if this index were removed. */
  const contribution = async (c: Candidate) => {
    const without = new Map(after)
    await db.exec('begin')
    try {
      await db.exec(`drop index ${ident(c.name)}`)
      for (const q of helped(c)) {
        const plain = await explain(db, statements.get(q.id) as string, true)
        const again = await explain(db, statements.get(q.id) as string, true)
        const timeMs = median([plain['Execution Time'] ?? 0, again['Execution Time'] ?? 0])
        without.set(q.id, { ...at(after, q.id), timeMs })
      }
    } finally {
      await db.exec('rollback')
    }
    return Math.max(0, 1 - total(after) / total(without))
  }

  const recommendations: Recommendation[] = []
  for (const candidate of chosen) {
    say('finish', `Weighing the write cost of ${candidate.name}`)
    const table = schema.tables.find((t) => t.name === candidate.table)
    const insert = table ? insertSql(schema, table, 1000, hints, 10_000_000) : ''
    recommendations.push({
      candidate,
      sql: createIndexSql(candidate, schema, true),
      sizeBytes: await indexSize(db, candidate.name),
      writeCostMs: insert ? await writeCost(db, insert, candidate.name, now) : 0,
      gain: await contribution(candidate),
      helps: helped(candidate).map((q) => ({
        queryId: q.id,
        beforeMs: at(baseline, q.id).timeMs,
        afterMs: at(after, q.id).timeMs,
        beforeBuffers: at(baseline, q.id).buffers,
        afterBuffers: at(after, q.id).buffers,
      })),
    })
  }

  const buffers = (m: Map<string, Measurement>) =>
    input.queries.reduce((sum, q) => sum + q.weight * at(m, q.id).buffers, 0)
  const tableRows: Report['rowCounts'] = []
  for (const t of order) {
    tableRows.push({ table: t.name, rows: await scalar(db, `select count(*) as n from ${ident(t.name)}`) })
  }

  recommendations.sort((a, b) => b.gain - a.gain)

  return {
    rowCounts: tableRows,
    queries: input.queries.map((q) => ({ query: q, before: at(baseline, q.id), after: at(after, q.id) })),
    recommendations,
    rejected,
    audit: auditIndexes(
      schema,
      [...baseline.values()].map((m) => m.plan),
    ),
    beforeMs: total(baseline),
    afterMs: total(after),
    beforeBuffers: buffers(baseline),
    afterBuffers: buffers(after),
    elapsedMs: now() - started,
  }
}
