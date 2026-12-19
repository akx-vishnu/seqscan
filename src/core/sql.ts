/** Quote an identifier only when Postgres would need it. */
export function ident(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`
}

export function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

const RESERVED = new Set(
  'all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric table then to trailing true union unique user using variadic when where window with'.split(
    ' ',
  ),
)

/** Split a script into statements, respecting strings, quoted names, dollar quoting and comments. */
export function splitStatements(script: string): string[] {
  const out: string[] = []
  let current = ''
  let i = 0
  const take = (end: number) => {
    current += script.slice(i, end)
    i = end
  }
  const endOf = (closer: string, from: number) => {
    const at = script.indexOf(closer, from)
    return at < 0 ? script.length : at + closer.length
  }
  while (i < script.length) {
    const c = script[i]
    if (c === "'" || c === '"') {
      take(endOf(c, i + 1))
    } else if (c === '-' && script[i + 1] === '-') {
      const at = script.indexOf('\n', i)
      i = at < 0 ? script.length : at
    } else if (c === '/' && script[i + 1] === '*') {
      i = endOf('*/', i + 2)
    } else if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(script.slice(i))?.[0]
      take(tag ? endOf(tag, i + tag.length) : i + 1)
    } else if (c === ';') {
      if (current.trim()) out.push(current.trim())
      current = ''
      i++
    } else {
      take(i + 1)
    }
  }
  if (current.trim()) out.push(current.trim())
  return out
}
