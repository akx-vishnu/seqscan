import { describe, expect, it } from 'vitest'
import { median, singleStatement } from './advisor'
import { auditIndexes } from './audit'
import { analyzeAccess, candidateName, createIndexSql, dedupe, proposeCandidates } from './candidates'
import { parseCondition, parseRef, unwrap } from './conditions'
import { addHint, columnExpression, insertOrder, insertSql, rowCounts, type Hints } from './datagen'
import { bytes, ms, speedup } from './format'
import { toPlanNode, usesIndex } from './plan'
import { migrationSql, markdownReport } from './report'
import { allowedValues } from './schema'
import { decodeWorkload, encodeWorkload } from './share'
import { EXAMPLE } from './example'
import { ident, literal, splitStatements } from './sql'
import type { Column, IndexInfo, Report, Schema, Table } from './types'

const column = (name: string, type: string, extra: Partial<Column> = {}): Column => ({
  name,
  type,
  notNull: true,
  generated: false,
  enumValues: [],
  allowed: [],
  ...extra,
})

const users: Table = {
  name: 'users',
  columns: [column('id', 'bigint', { generated: true }), column('email', 'text')],
  foreignKeys: [],
  uniqueSets: [['id']],
}
const posts: Table = {
  name: 'posts',
  columns: [
    column('id', 'bigint', { generated: true }),
    column('user_id', 'bigint'),
    column('state', 'text', { allowed: ['draft', 'live'] }),
    column('tags', 'text[]'),
  ],
  foreignKeys: [{ column: 'user_id', refTable: 'users', refColumn: 'id' }],
  uniqueSets: [['id']],
}
const index = (name: string, keys: string[], extra: Partial<IndexInfo> = {}): IndexInfo => ({
  name,
  table: 'posts',
  keys,
  unique: false,
  primary: false,
  predicate: null,
  method: 'btree',
  ...extra,
})
const schema: Schema = { tables: [posts, users], indexes: [] }

describe('sql helpers', () => {
  it('quotes only what needs quoting', () => {
    expect(ident('orders')).toBe('orders')
    expect(ident('order')).toBe('"order"')
    expect(ident('My"Col')).toBe('"My""Col"')
    expect(literal("it's")).toBe("'it''s'")
  })

  it('splits statements without breaking strings, comments or function bodies', () => {
    const script = "create table a (x text default ';'); -- drop; \n/* ; */ create function f() returns int as $b$ select 1; $b$ language sql;"
    expect(splitStatements(script)).toHaveLength(2)
  })

  it('accepts one readable statement per query', () => {
    const q = (sql: string) => singleStatement({ id: 'a', label: 'L', weight: 1, sql })
    expect(q("select '$1';")).toBe("select '$1'")
    expect(() => q('select 1; select 2')).toThrow(/exactly one/)
    expect(() => q('insert into t values (1)')).toThrow(/only SELECT/)
    expect(() => q('select * from t where id = $1')).toThrow(/parameters/)
  })
})

describe('condition parsing', () => {
  it('reads equality, ranges, lists and wrapped columns', () => {
    const { predicates } = parseCondition(
      "((lower(u.email) = 'a@b.c'::text) AND (p.state = ANY ('{draft,live}'::text[])) AND (p.total >= '5'::numeric) AND (p.at > (now() - '7 days'::interval)) AND (p.deleted_at IS NULL) AND (u.name ~~ 'ab%'::text))",
    )
    expect(predicates.map((p) => `${p.ref.alias}.${p.ref.column}:${p.op}`)).toEqual([
      'u.email:eq',
      'p.state:in',
      'p.total:range',
      'p.at:range',
      'p.deleted_at:isnull',
      'u.name:prefix',
    ])
    expect(predicates[0].ref.fn).toBe('lower')
    expect(predicates[1].values).toEqual(['draft', 'live'])
  })

  it('separates joins from filters and skips what an index cannot serve', () => {
    expect(parseCondition('(p.user_id = u.id)').joins).toHaveLength(1)
    expect(parseCondition('((p.id = 1) OR (p.id = 2))')).toEqual({ predicates: [], joins: [] })
    expect(parseCondition("(u.name ~~ '%ab'::text)").predicates).toEqual([])
    expect(parseCondition('(u.active)').predicates[0].values).toEqual(['true'])
  })

  it('handles quoting and parentheses', () => {
    expect(parseRef('("Order"."User Id")::text')).toEqual({ alias: 'Order', column: 'User Id' })
    expect(unwrap('(a) AND (b)')).toBe('(a) AND (b)')
    expect(unwrap("((x = ')'))")).toBe("x = ')'")
  })
})

const plan = toPlanNode({
  'Node Type': 'Sort',
  'Sort Key': ['p.id DESC'],
  Output: ['p.id', 'u.email'],
  Plans: [
    {
      'Node Type': 'Hash Join',
      'Hash Cond': '(p.user_id = u.id)',
      Output: ['p.id', 'u.email'],
      Plans: [
        {
          'Node Type': 'Seq Scan',
          'Relation Name': 'posts',
          Alias: 'p',
          Filter: "(p.state = 'live'::text)",
          Output: ['p.id', 'p.user_id', 'p.state', 'p.tags'],
        },
        { 'Node Type': 'Index Scan', 'Relation Name': 'users', Alias: 'u', 'Index Name': 'users_pkey' },
      ],
    },
  ],
})

describe('candidates', () => {
  const access = analyzeAccess(plan)

  it('reads filters, joins, sort order and used columns from a plan', () => {
    const p = access.find((a) => a.alias === 'p')!
    expect(p.joinColumns).toEqual(['user_id'])
    expect(p.sort).toEqual([{ ref: { alias: 'p', column: 'id' }, desc: true }])
    expect(p.columns).not.toContain('tags')
    expect(usesIndex(plan, 'users_pkey')).toBe(true)
  })

  it('proposes join, partial and sorted indexes without repeating existing ones', () => {
    const all = proposeCandidates(access, schema)
    const sql = all.map((c) => createIndexSql(c, schema))
    expect(sql.some((s) => s.includes('ON posts (user_id);'))).toBe(true)
    expect(sql.some((s) => s.includes("WHERE state = 'live'"))).toBe(true)
    expect(sql.some((s) => s.includes('(state, id DESC)'))).toBe(true)
    expect(dedupe(all, { ...schema, indexes: [index('x', ['user_id'])] })).toHaveLength(all.length - 1)
  })

  it('knows which columns a single-table query reads, so covering indexes are complete', () => {
    const single = toPlanNode({
      'Node Type': 'Seq Scan',
      'Relation Name': 'posts',
      Alias: 'posts',
      Filter: '(posts.user_id = 1)',
      Output: ['id', 'lower(state)'],
    })
    const [only] = analyzeAccess(single)
    expect(only.columns.sort()).toEqual(['id', 'state', 'user_id'])
    const covering = proposeCandidates([only], schema).find((c) => c.include.length)
    expect([...covering!.include].sort()).toEqual(['id', 'state'])
  })

  it('uses GIN for arrays and keeps names within the Postgres limit', () => {
    const c = { name: 'n', table: 'posts', keys: ['tags'], include: [], where: null, reason: '' }
    expect(createIndexSql(c, schema, true)).toBe('CREATE INDEX CONCURRENTLY n ON posts USING gin (tags);')
    const long = candidateName('a'.repeat(40), ['b'.repeat(40)], null)
    expect(long.length).toBeLessThanOrEqual(63)
    expect(candidateName('t', ['a'], "s = 'x'")).not.toBe(candidateName('t', ['a'], "s = 'y'"))
  })
})

describe('data generation', () => {
  it('inserts parents first and gives them fewer rows', () => {
    expect(insertOrder(schema).map((t) => t.name)).toEqual(['users', 'posts'])
    expect([...rowCounts(schema, 10_000)]).toEqual([
      ['posts', 10_000],
      ['users', 2000],
    ])
  })

  it('plants looked-up values and draws foreign keys from the parent', () => {
    const hints: Hints = new Map()
    addHint(hints, 'users', 'email', 'a@b.c')
    addHint(hints, 'users', 'email', 'zed%', true)
    const email = columnExpression(users, users.columns[1], 1000, hints)
    expect(email).toContain("'a@b.c'")
    expect(email).toContain("'zed'")
    const sql = insertSql(schema, posts, 10, hints)
    expect(sql).toContain('select array(select id from users')
    expect(sql).not.toContain('(id,')
  })

  it('reads IN-list checks', () => {
    expect(allowedValues("CHECK ((s = ANY (ARRAY['a'::text, 'b''c'::text])))")).toEqual(['a', "b'c"])
    expect(allowedValues('CHECK ((n > 0))')).toEqual([])
  })
})

describe('audit', () => {
  it('flags duplicates, prefixes and unused indexes, never unique ones', () => {
    const indexes = [
      index('a', ['state']),
      index('b', ['state', 'user_id']),
      index('c', ['state', 'user_id']),
      index('u', ['id'], { unique: true }),
    ]
    const found = auditIndexes({ ...schema, indexes }, [plan])
    expect(found.map((f) => `${f.index}:${f.kind}`)).toEqual(['a:redundant-prefix', 'b:duplicate', 'c:unused'])
  })
})

const measurement = { timeMs: 10, buffers: 5, cost: 1, plan }
const report: Report = {
  rowCounts: [],
  queries: [
    { query: { id: 'q', label: 'A|B', sql: '', weight: 1 }, before: measurement, after: { ...measurement, timeMs: 1 } },
  ],
  recommendations: [
    {
      candidate: { name: 'idx_a', table: 'posts', keys: ['a'], include: [], where: null, reason: 'filter on a' },
      sql: 'CREATE INDEX CONCURRENTLY idx_a ON posts (a);',
      sizeBytes: 2048,
      writeCostMs: 1,
      gain: 0.5,
      helps: [],
    },
  ],
  rejected: [],
  audit: [],
  beforeMs: 10,
  afterMs: 1,
  beforeBuffers: 5,
  afterBuffers: 1,
  elapsedMs: 100,
}

describe('output', () => {
  it('writes a migration with a rollback and a Markdown report', () => {
    expect(migrationSql(report)).toContain('-- DROP INDEX CONCURRENTLY idx_a;')
    expect(migrationSql({ ...report, recommendations: [] })).toContain('No index')
    expect(markdownReport(report)).toContain('| A\\|B | 10.0 ms | 1.00 ms |')
  })

  it('formats numbers', () => {
    expect(ms(1500)).toBe('1.50 s')
    expect(ms(0.045)).toBe('0.045 ms')
    expect(bytes(3 * 1024 * 1024)).toBe('3.0 MB')
    expect(speedup(100, 2)).toBe('50x faster')
    expect(speedup(10, 10.2)).toBe('about the same')
    expect(speedup(10, 20)).toBe('2.0x slower')
    expect(median([3, 1, 2, 10])).toBe(2.5)
  })
})

describe('share links', () => {
  it('round-trips a workload', async () => {
    await expect(decodeWorkload(await encodeWorkload(EXAMPLE))).resolves.toEqual(EXAMPLE)
  })

  it('rejects damaged or unexpected data', async () => {
    await expect(decodeWorkload('nonsense!!')).rejects.toThrow(/damaged/)
    const odd = await encodeWorkload({ ...EXAMPLE, scale: 1e9 })
    await expect(decodeWorkload(odd)).rejects.toThrow(/damaged/)
  })
})
