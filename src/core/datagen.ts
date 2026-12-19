import { ident, literal } from './sql'
import type { Column, Schema, Table } from './types'

/** Values the workload compares against, per "table.column", so predicates match real rows. */
export type Hints = Map<string, { values: Set<string>; prefixes: Set<string> }>

export function addHint(hints: Hints, table: string, column: string, value: string, prefix = false) {
  const key = `${table}.${column}`
  let hint = hints.get(key)
  if (!hint) hints.set(key, (hint = { values: new Set(), prefixes: new Set() }))
  if (prefix) hint.prefixes.add(value.slice(0, value.indexOf('%')))
  else hint.values.add(value)
}

/** Parents before children. Tables in a foreign key cycle keep their declared order. */
export function insertOrder(schema: Schema): Table[] {
  const done = new Set<string>()
  const out: Table[] = []
  const visit = (table: Table, stack: Set<string>) => {
    if (done.has(table.name) || stack.has(table.name)) return
    stack.add(table.name)
    for (const fk of table.foreignKeys) {
      const parent = schema.tables.find((t) => t.name === fk.refTable)
      if (parent) visit(parent, stack)
    }
    stack.delete(table.name)
    done.add(table.name)
    out.push(table)
  }
  for (const table of schema.tables) visit(table, new Set())
  return out
}

/** The deepest child gets `scale` rows; each level of parents gets a fifth of the one below. */
export function rowCounts(schema: Schema, scale: number): Map<string, number> {
  const level = new Map<string, number>()
  for (const t of insertOrder(schema)) {
    const parents = t.foreignKeys.filter((f) => f.refTable !== t.name).map((f) => (level.get(f.refTable) ?? 0) + 1)
    level.set(t.name, Math.max(0, ...parents))
  }
  const deepest = Math.max(0, ...level.values())
  const related = new Set(schema.tables.flatMap((t) => t.foreignKeys.flatMap((f) => [t.name, f.refTable])))
  return new Map(
    schema.tables.map((t) => {
      const rows = related.has(t.name) ? scale / 5 ** (deepest - (level.get(t.name) ?? 0)) : scale
      return [t.name, Math.max(Math.min(scale, 200), Math.round(rows))]
    }),
  )
}

/** Skewed pick from a SQL array: early entries are far more common, as in real data. */
const pick = (array: string, skew = 2) => `(${array})[1 + floor(power(random(), ${skew}) * cardinality(${array}))::int]`

const textArray = (values: Iterable<string>) => `array[${[...values].map(literal).join(', ')}]`

const INTEGER = /^(smallint|integer|bigint)$/
const NUMERIC = /^(numeric|real|double precision|money)/

function baseValue(column: Column, rows: number, unique: boolean): string {
  const { type, name } = column
  const list = column.enumValues.length ? column.enumValues : column.allowed
  if (list.length) return `${pick(textArray(list))}::${type}`
  if (type.endsWith('[]')) {
    const element = type.slice(0, -2)
    return `array[(1 + floor(random() * 50))::int::text, (1 + floor(random() * 50))::int::text]::${element}[]`
  }
  if (INTEGER.test(type)) {
    if (unique) return 'g'
    return type === 'smallint' ? 'floor(random() * 100)::int' : 'floor(power(random(), 2) * 5000)::int'
  }
  if (NUMERIC.test(type)) {
    if (unique) return 'g'
    const precision = /\((\d+),(\d+)\)/.exec(type)
    const max = precision ? Math.min(1000, 10 ** (Number(precision[1]) - Number(precision[2])) - 1) : 1000
    return `round((0.01 + random() * ${max - 0.01})::numeric, ${precision?.[2] ?? 2})`
  }
  if (type === 'boolean') return 'random() < 0.1'
  if (type.startsWith('timestamp') || type === 'date') {
    return unique ? `now() - g * interval '1 minute'` : `now() - power(random(), 1.5) * interval '730 days'`
  }
  if (type.startsWith('time')) return `time '00:00' + random() * interval '23 hours'`
  if (type === 'interval') return `random() * interval '30 days'`
  if (type === 'uuid') return 'gen_random_uuid()'
  if (type === 'json' || type === 'jsonb') return `jsonb_build_object('n', floor(random() * 100), 'tag', 't' || (g % 20))`
  if (type === 'bytea') return `decode(md5(g::text), 'hex')`
  if (type === 'inet') return `('10.0.0.0'::inet + floor(random() * 65000)::int)`

  const length = Number(/\((\d+)\)/.exec(type)?.[1] ?? 0)
  const fit = (sql: string) => (length ? `left(${sql}, ${length})` : sql)
  const distinct = unique ? 'g' : `floor(random() * ${Math.max(10, Math.round(rows / 10))})::int`
  // Short columns keep the number, so unique values stay unique.
  if (length && length < 12) {
    return unique ? `right(lpad(to_hex(g), ${length}, '0'), ${length})` : fit(`md5((${distinct})::text)`)
  }
  if (/email/i.test(name)) return fit(`'user' || ${distinct} || '@example.com'`)
  if (/country/i.test(name)) return fit(pick(textArray(['India', 'United States', 'Germany', 'Brazil', 'Japan'])))
  if (/city/i.test(name)) return fit(pick(textArray(['Kochi', 'Bengaluru', 'Mumbai', 'Berlin', 'Austin', 'Pune'])))
  return fit(`'${name.replaceAll("'", '')}_' || ${distinct}`)
}

export function columnExpression(table: Table, column: Column, rows: number, hints: Hints): string {
  const unique = table.uniqueSets.some((set) => set.length === 1 && set[0] === column.name)
  const fk = table.foreignKeys.find((f) => f.column === column.name)
  if (fk) {
    // Self references stay NULL when allowed: the parent rows do not exist yet.
    if (fk.refTable === table.name && !column.notNull) return 'null'
    return unique ? `p_${column.name}.v[g]` : pick(`p_${column.name}.v`, 1.6)
  }
  let value = baseValue(column, rows, unique)
  const hint = hints.get(`${table.name}.${column.name}`)
  if (hint && !column.enumValues.length && !column.allowed.length) {
    const values = [...hint.values]
    const prefix = [...hint.prefixes][0]
    if (prefix !== undefined) {
      value = `case when random() < 0.01 then ${literal(prefix)} || g else ${value} end`
    }
    if (values.length && unique) {
      const cases = values.map((v, i) => `when g = ${i + 1} then ${literal(v)}::${column.type}`).join(' ')
      value = `case ${cases} else (${value})::${column.type} end`
    } else if (values.length && column.type !== 'boolean') {
      // A looked-up value matches a handful of rows, never a large share of the table.
      const share = Math.min(0.02, (20 * values.length) / rows)
      value = `case when random() < ${share} then ${pick(textArray(values), 1)}::${column.type} else (${value})::${column.type} end`
    }
  }
  if (!column.notNull && !unique) value = `case when random() < 0.05 then null else ${value} end`
  return value
}

export function insertSql(schema: Schema, table: Table, rows: number, hints: Hints, offset = 0): string {
  const columns = table.columns.filter((c) => !c.generated)
  const g = offset ? `g.n + ${offset}` : 'g.n'
  if (columns.length === 0) return `insert into ${ident(table.name)} select from generate_series(1, ${rows});`
  const parents = columns.flatMap((c) => {
    const fk = table.foreignKeys.find((f) => f.column === c.name)
    const selfNull = fk && fk.refTable === table.name && !c.notNull
    if (!fk || selfNull || !schema.tables.some((t) => t.name === fk.refTable)) return []
    return `(select array(select ${ident(fk.refColumn)} from ${ident(fk.refTable)} limit 50000) as v) as p_${c.name}`
  })
  const from = [`(select ${g} as g from generate_series(1, ${rows}) as g(n)) as s`, ...parents]
  return (
    `insert into ${ident(table.name)} (${columns.map((c) => ident(c.name)).join(', ')})\n` +
    `select ${columns.map((c) => columnExpression(table, c, rows, hints)).join(',\n  ')}\n` +
    `from ${from.join(', ')}\non conflict do nothing;`
  )
}
