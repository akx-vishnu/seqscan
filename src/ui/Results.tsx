import { useState } from 'react'
import { bytes, count, ms, speedup } from '../core/format'
import { markdownReport, migrationSql } from '../core/report'
import type { Recommendation, Report } from '../core/types'
import { PlanTree } from './PlanTree'

function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    )
  return (
    <button type="button" className="ghost" onClick={copy}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy blocked: select the text' : label}
    </button>
  )
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

function Card({ rec, report, rank }: { rec: Recommendation; report: Report; rank: number }) {
  const label = (id: string) => report.queries.find((q) => q.query.id === id)?.query.label
  return (
    <li className="card">
      <header>
        <span className="rank">#{rank}</span>
        <p className="reason">{rec.candidate.reason}</p>
      </header>
      <pre>
        <code>{rec.sql}</code>
      </pre>
      <dl className="facts">
        <div>
          <dt>Without it, the workload loses</dt>
          <dd>{Math.round(rec.gain * 100)}% of its speed</dd>
        </div>
        <div>
          <dt>Size on disk</dt>
          <dd>{bytes(rec.sizeBytes)}</dd>
        </div>
        <div>
          <dt>Extra per 1,000 inserts, roughly</dt>
          <dd>{rec.writeCostMs < 0.5 ? 'under 0.5 ms' : ms(rec.writeCostMs)}</dd>
        </div>
      </dl>
      <ul className="helps">
        {rec.helps.map((h) => (
          <li key={h.queryId}>
            <span>{label(h.queryId)}</span>
            <b>
              {ms(h.beforeMs)} → {ms(h.afterMs)}
            </b>
            <small>
              {count(h.beforeBuffers)} → {count(h.afterBuffers)} pages
            </small>
          </li>
        ))}
      </ul>
      <Copy text={rec.sql} label="Copy SQL" />
    </li>
  )
}

export function Results({ report }: { report: Report }) {
  const [selected, setSelected] = useState(report.queries[0].query.id)
  const plans = report.queries.find((q) => q.query.id === selected) ?? report.queries[0]
  const slowest = Math.max(...report.queries.flatMap((q) => [q.before.timeMs, q.after.timeMs]))
  const width = (value: number) => `${Math.max(0.6, (value / slowest) * 100)}%`
  const n = report.recommendations.length

  return (
    <div className="results">
      <section className="headline" aria-labelledby="headline">
        <h2 id="headline">
          {n === 0 ? (
            'No new index is worth adding.'
          ) : (
            <>
              <em>{speedup(report.beforeMs, report.afterMs)}</em> with {n} new {n === 1 ? 'index' : 'indexes'}
            </>
          )}
        </h2>
        <p>
          Weighted workload time went from {ms(report.beforeMs)} to {ms(report.afterMs)}. Measured on{' '}
          {report.rowCounts.map((t) => `${count(t.rows)} ${t.table}`).join(', ')} in {ms(report.elapsedMs)}.
        </p>
        <div className="actions">
          <button type="button" className="primary" onClick={() => download('seqscan_indexes.sql', migrationSql(report))}>
            Download migration.sql
          </button>
          <Copy text={markdownReport(report)} label="Copy report as Markdown" />
        </div>
      </section>

      <section aria-labelledby="timing">
        <h3 id="timing">Before and after, per query</h3>
        <ul className="bars">
          {report.queries.map(({ query, before, after }) => (
            <li key={query.id}>
              <div className="bar-label">
                <span>{query.label}</span>
                <b>{speedup(before.timeMs, after.timeMs)}</b>
              </div>
              <div className="bar before">
                <i style={{ width: width(before.timeMs) }} />
                <span>{ms(before.timeMs)}</span>
              </div>
              <div className="bar after">
                <i style={{ width: width(after.timeMs) }} />
                <span>{ms(after.timeMs)}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {n > 0 && (
        <section aria-labelledby="recs">
          <h3 id="recs">Indexes to add</h3>
          <ol className="cards">
            {report.recommendations.map((rec, i) => (
              <Card key={rec.candidate.name} rec={rec} report={report} rank={i + 1} />
            ))}
          </ol>
        </section>
      )}

      {report.audit.length > 0 && (
        <section aria-labelledby="audit">
          <h3 id="audit">Indexes you already have that deserve a second look</h3>
          <ul className="audit">
            {report.audit.map((a) => (
              <li key={a.index}>
                <span className={`tag ${a.kind}`}>{a.kind.replace('-', ' ')}</span>
                <code>{a.index}</code>
                <span>{a.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="plans">
        <h3 id="plans">Query plans</h3>
        <label className="plan-pick">
          Query
          <select value={selected} onChange={(e) => setSelected(e.target.value)}>
            {report.queries.map((q) => (
              <option key={q.query.id} value={q.query.id}>
                {q.query.label}
              </option>
            ))}
          </select>
        </label>
        <div className="plans">
          <PlanTree title="Before" plan={plans.before.plan} />
          <PlanTree title="After" plan={plans.after.plan} />
        </div>
      </section>

      {report.rejected.length > 0 && (
        <details className="rejected">
          <summary>{report.rejected.length} candidates tested and turned down</summary>
          <ul>
            {report.rejected.map((r) => (
              <li key={r.candidate.name}>
                <code>
                  {r.candidate.table} ({r.candidate.keys.join(', ')})
                  {r.candidate.include.length > 0 && ` include (${r.candidate.include.join(', ')})`}
                  {r.candidate.where && ` where ${r.candidate.where}`}
                </code>
                <span>{r.why}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
