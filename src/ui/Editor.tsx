import type { Input } from '../core/advisor'
import { count } from '../core/format'
import { SCALES } from '../core/share'
import type { Query } from '../core/types'

interface Props {
  input: Input
  onChange: (input: Input) => void
  disabled: boolean
}

const MAX_QUERIES = 20

export function Editor({ input, onChange, disabled }: Props) {
  const setQuery = (id: string, patch: Partial<Query>) =>
    onChange({ ...input, queries: input.queries.map((q) => (q.id === id ? { ...q, ...patch } : q)) })

  const addQuery = () => {
    const n = 1 + Math.max(0, ...input.queries.map((q) => Number(q.id.slice(1)) || 0))
    onChange({
      ...input,
      queries: [...input.queries, { id: `q${n}`, label: `Query ${n}`, weight: 1, sql: 'select *\nfrom ' }],
    })
  }

  return (
    <fieldset className="editor" disabled={disabled}>
      <legend className="sr-only">Your workload</legend>
      <section className="panel schema" aria-labelledby="schema-title">
        <h2 id="schema-title">
          <span className="step">1</span> Schema
        </h2>
        <p className="hint">Tables, constraints and the indexes you already have.</p>
        <textarea
          aria-label="Schema SQL"
          spellCheck={false}
          value={input.schemaSql}
          onChange={(e) => onChange({ ...input, schemaSql: e.target.value })}
        />
      </section>

      <section className="panel" aria-labelledby="queries-title">
        <h2 id="queries-title">
          <span className="step">2</span> Queries
        </h2>
        <p className="hint">The slow or frequent ones. Weight is how often each runs compared with the others.</p>
        <ul className="queries">
          {input.queries.map((q) => (
            <li key={q.id}>
              <div className="query-head">
                <input
                  className="label"
                  aria-label="Query name"
                  value={q.label}
                  onChange={(e) => setQuery(q.id, { label: e.target.value })}
                />
                <label className="weight">
                  weight
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={q.weight}
                    onChange={(e) => setQuery(q.id, { weight: Math.max(1, Number(e.target.value) || 1) })}
                  />
                </label>
                <button
                  type="button"
                  className="ghost"
                  aria-label={`Remove ${q.label}`}
                  disabled={input.queries.length === 1}
                  onClick={() => onChange({ ...input, queries: input.queries.filter((x) => x.id !== q.id) })}
                >
                  ✕
                </button>
              </div>
              <textarea
                aria-label={`SQL for ${q.label}`}
                spellCheck={false}
                rows={Math.min(9, q.sql.split('\n').length + 1)}
                value={q.sql}
                onChange={(e) => setQuery(q.id, { sql: e.target.value })}
              />
            </li>
          ))}
        </ul>
        <button type="button" className="ghost add" onClick={addQuery} disabled={input.queries.length >= MAX_QUERIES}>
          + Add query
        </button>
        <label className="scale">
          Rows in the largest table
          <select value={input.scale} onChange={(e) => onChange({ ...input, scale: Number(e.target.value) })}>
            {SCALES.map((s) => (
              <option key={s} value={s}>
                {count(s)}
              </option>
            ))}
          </select>
        </label>
      </section>
    </fieldset>
  )
}
