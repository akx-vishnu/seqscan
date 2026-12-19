/**
 * Parse the condition strings Postgres prints in `EXPLAIN (VERBOSE)` output.
 * Only shapes an index can serve are returned; everything else is ignored.
 */
export type Operator = 'eq' | 'in' | 'range' | 'prefix' | 'contains' | 'isnull'

export interface ColumnRef {
  alias: string
  column: string
  /** Set when the column is wrapped, e.g. `lower(c.email)`. */
  fn?: 'lower' | 'upper' | 'date'
}

export interface Predicate {
  ref: ColumnRef
  op: Operator
  /** Literal values compared against, when the other side is a constant. */
  values: string[]
}

export interface JoinPredicate {
  left: ColumnRef
  right: ColumnRef
}

export interface Parsed {
  predicates: Predicate[]
  joins: JoinPredicate[]
}

/** Split on a top-level boolean keyword, ignoring strings and nested parentheses. */
function splitTop(text: string, keyword: 'AND' | 'OR'): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  const needle = ` ${keyword} `
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      i = end < 0 ? text.length : end
    } else if (c === '(' || c === '[') depth++
    else if (c === ')' || c === ']') depth--
    else if (depth === 0 && text.startsWith(needle, i)) {
      parts.push(text.slice(start, i))
      start = i + needle.length
      i = start - 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** Remove parentheses that wrap the whole expression. */
export function unwrap(text: string): string {
  let out = text.trim()
  while (out.startsWith('(') && out.endsWith(')')) {
    let depth = 0
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i] === "'") {
        const end = out.indexOf("'", i + 1)
        i = end < 0 ? out.length : end
      } else if (out[i] === '(') depth++
      else if (out[i] === ')' && --depth === 0) return out
    }
    out = out.slice(1, -1).trim()
  }
  return out
}

const CAST = /::(?:[a-z_][a-z0-9_ ]*|"[^"]+")(?:\(\d+(?:,\d+)?\))?(?:\[\])?$/i
const stripCast = (s: string): string => unwrap(s.replace(CAST, ''))

const NAME = '(?:"(?:[^"]|"")+"|[a-z_][a-z0-9_$]*)'
const REF = new RegExp(`^(${NAME})\\.(${NAME})$`, 'i')
const QUALIFIED = new RegExp(`(?<![\\w.])${NAME}\\.[a-z_"]`, 'i')
const unquote = (s: string) => (s.startsWith('"') ? s.slice(1, -1).replaceAll('""', '"') : s)

export function parseRef(text: string): ColumnRef | null {
  const bare = stripCast(unwrap(text))
  const wrapped = /^(lower|upper|date)\((.*)\)$/i.exec(bare)
  if (wrapped) {
    const inner = parseRef(wrapped[2])
    return inner && !inner.fn ? { ...inner, fn: wrapped[1].toLowerCase() as ColumnRef['fn'] } : null
  }
  const m = REF.exec(bare)
  return m ? { alias: unquote(m[1]), column: unquote(m[2]) } : null
}

/** A constant: a literal, a number, or an expression with no column reference. */
function constant(text: string): { values: string[] } | null {
  const bare = stripCast(unwrap(text))
  const str = /^'((?:[^']|'')*)'$/.exec(bare)
  if (str) return { values: [str[1].replaceAll("''", "'")] }
  if (/^-?\d+(\.\d+)?$/.test(bare) || bare === 'true' || bare === 'false') return { values: [bare] }
  if (QUALIFIED.test(bare.replace(/'(?:[^']|'')*'/g, "''"))) return null
  // now(), CURRENT_DATE and arithmetic on them: fixed for one run, value unknown here.
  return /^(now\(\)|current_date|current_timestamp|\()/i.test(bare) ? { values: [] } : null
}

function arrayValues(text: string): string[] | null {
  const bare = stripCast(unwrap(text))
  const body = /^'\{(.*)\}'$/.exec(bare)?.[1]
  if (body !== undefined) {
    return [...body.matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map((m) => (m[1] ?? m[2]).replaceAll("''", "'"))
  }
  const array = /^ARRAY\[(.*)\]$/.exec(bare)?.[1]
  return array === undefined ? null : array.split(', ').flatMap((v) => constant(v)?.values ?? [])
}

export function parseCondition(condition: string): Parsed {
  const out: Parsed = { predicates: [], joins: [] }
  const visit = (raw: string): void => {
    const text = unwrap(raw)
    // An OR cannot be served by one B-tree index, so it yields no candidate.
    if (splitTop(text, 'OR').length > 1) return
    const ands = splitTop(text, 'AND')
    if (ands.length > 1) return ands.forEach(visit)

    const isNull = /^(.*) IS NULL$/.exec(text)
    if (isNull) {
      const ref = parseRef(isNull[1])
      if (ref) out.predicates.push({ ref, op: 'isnull', values: [] })
      return
    }
    // A boolean column used on its own, e.g. `(u.active)`.
    const flag = parseRef(text)
    if (flag && REF.test(text)) {
      out.predicates.push({ ref: flag, op: 'eq', values: ['true'] })
      return
    }
    const m = /^(.*?) (=|>=|<=|>|<|~~\*|~~|@>) (.*)$/.exec(text)
    if (!m) return
    const [, lhs, symbol, rhs] = m
    const left = parseRef(lhs)
    const right = parseRef(rhs)
    if (left && right) {
      if (symbol === '=' && left.alias !== right.alias) out.joins.push({ left, right })
      return
    }
    const ref = left ?? right
    if (!ref) return
    const other = left ? rhs : lhs

    const any = /^ANY \((.*)\)$/.exec(other)
    if (any) {
      const values = arrayValues(any[1])
      if (symbol === '=' && values) out.predicates.push({ ref, op: 'in', values })
      return
    }
    const value = constant(other)
    if (!value) return
    if (symbol === '=') out.predicates.push({ ref, op: 'eq', values: value.values })
    else if (symbol === '@>') out.predicates.push({ ref, op: 'contains', values: value.values })
    else if (symbol === '~~') {
      if (/^[^%_]+%/.test(value.values[0] ?? '')) out.predicates.push({ ref, op: 'prefix', values: value.values })
    } else if (symbol !== '~~*') out.predicates.push({ ref, op: 'range', values: value.values })
  }
  visit(condition)
  return out
}
