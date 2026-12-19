import type { Column, Db, IndexInfo, Schema, Table } from './types'

interface ColumnRow {
  tbl: string
  col: string
  type: string
  notnull: boolean
  generated: boolean
  enums: string[] | null
}
interface ConstraintRow {
  tbl: string
  contype: string
  cols: string[] | null
  reftbl: string | null
  refcols: string[] | null
  def: string
}
interface IndexRow {
  name: string
  tbl: string
  uniq: boolean
  prim: boolean
  method: string
  keys: string[]
  pred: string | null
}

const COLUMNS = `
select c.relname as tbl, a.attname as col, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as notnull,
  (a.attidentity <> '' or a.attgenerated <> '' or coalesce(pg_get_expr(d.adbin, d.adrelid) like 'nextval(%', false)) as generated,
  (select array_agg(e.enumlabel::text order by e.enumsortorder) from pg_enum e where e.enumtypid = a.atttypid) as enums
from pg_class c
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
where c.relkind = 'r'
order by c.oid, a.attnum`

const CONSTRAINTS = `
select c.relname as tbl, k.contype,
  (select array_agg(a.attname::text order by u.ord) from unnest(k.conkey) with ordinality u(n, ord)
     join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n) as cols,
  f.relname as reftbl,
  (select array_agg(a.attname::text order by u.ord) from unnest(k.confkey) with ordinality u(n, ord)
     join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.n) as refcols,
  pg_get_constraintdef(k.oid) as def
from pg_constraint k
join pg_class c on c.oid = k.conrelid
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
left join pg_class f on f.oid = k.confrelid`

const INDEXES = `
select i.relname as name, t.relname as tbl, x.indisunique as uniq, x.indisprimary as prim, am.amname as method,
  (select array_agg(pg_get_indexdef(x.indexrelid, k, true) order by k) from generate_series(1, x.indnkeyatts) k) as keys,
  pg_get_expr(x.indpred, x.indrelid) as pred
from pg_index x
join pg_class i on i.oid = x.indexrelid
join pg_class t on t.oid = x.indrelid
join pg_namespace n on n.oid = t.relnamespace and n.nspname = 'public'
join pg_am am on am.oid = i.relam
order by i.oid`

/** Read the values of a single-column `IN (...)` check, as Postgres prints it. */
export function allowedValues(definition: string): string[] {
  const list = /= ANY \(\(?ARRAY\[(.*)\]/.exec(definition)?.[1]
  if (!list) return []
  return [...list.matchAll(/'((?:[^']|'')*)'|(-?\d+(?:\.\d+)?)/g)].map((m) => m[1]?.replaceAll("''", "'") ?? m[2])
}

export async function readSchema(db: Db): Promise<Schema> {
  const columns = (await db.query<ColumnRow>(COLUMNS)).rows
  const constraints = (await db.query<ConstraintRow>(CONSTRAINTS)).rows
  const indexRows = (await db.query<IndexRow>(INDEXES)).rows

  const tables = new Map<string, Table>()
  for (const r of columns) {
    let table = tables.get(r.tbl)
    if (!table) tables.set(r.tbl, (table = { name: r.tbl, columns: [], foreignKeys: [], uniqueSets: [] }))
    const column: Column = {
      name: r.col,
      type: r.type,
      notNull: r.notnull,
      generated: r.generated,
      enumValues: r.enums ?? [],
      allowed: [],
    }
    table.columns.push(column)
  }
  for (const k of constraints) {
    const table = tables.get(k.tbl)
    const cols = k.cols
    if (!table || !cols) continue
    const { reftbl, refcols } = k
    if (k.contype === 'f' && reftbl && refcols) {
      cols.forEach((column, i) => table.foreignKeys.push({ column, refTable: reftbl, refColumn: refcols[i] }))
    }
    if (k.contype === 'c' && cols.length === 1) {
      const column = table.columns.find((c) => c.name === cols[0])
      if (column) column.allowed = allowedValues(k.def)
    }
  }
  const indexes: IndexInfo[] = indexRows.map((r) => ({
    name: r.name,
    table: r.tbl,
    keys: r.keys,
    unique: r.uniq,
    primary: r.prim,
    predicate: r.pred,
    method: r.method,
  }))
  for (const index of indexes) {
    if (index.unique) tables.get(index.table)?.uniqueSets.push(index.keys.map((k) => k.replace(/^"|"$/g, '')))
  }
  return { tables: [...tables.values()], indexes }
}
