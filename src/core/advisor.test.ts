import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'
import { advise, InputError } from './advisor'
import { EXAMPLE } from './example'

describe('advise, against a real Postgres', () => {
  it('finds indexes for the example shop and measures the gain', async () => {
    const report = await advise(new PGlite(), { ...EXAMPLE, scale: 20_000 })
    console.log(
      report.recommendations.map((r) => `${r.sql} ${r.gain.toFixed(2)} ${r.sizeBytes} ${r.writeCostMs.toFixed(1)}`),
      report.queries.map((q) => `${q.query.label}: ${q.before.timeMs} -> ${q.after.timeMs}`),
      report.audit.map((a) => `${a.kind} ${a.index}`),
      report.rejected.map((r) => `${r.candidate.name}: ${r.why}`),
      report.rowCounts,
      report.elapsedMs,
    )
    const sql = report.recommendations.map((r) => r.sql).join('\n')
    expect(sql).toMatch(/ON orders \(customer_id/)
    expect(sql).toMatch(/lower\(email\)/)
    expect(sql).toMatch(/ON order_items \(order_id/)
    expect(report.afterMs).toBeLessThan(report.beforeMs / 3)
    expect(report.audit.map((a) => a.index)).toContain('orders_status_idx')
  }, 180_000)

  it('rejects input the user can fix with a clear message', async () => {
    const run = (schemaSql: string, sql: string) =>
      advise(new PGlite(), { schemaSql, scale: 200, queries: [{ id: 'a', label: 'Q', sql, weight: 1 }] })
    await expect(run('create table t (', 'select 1')).rejects.toThrow(/Schema error/)
    await expect(run('create table t (a int)', 'select * from nope')).rejects.toThrow(/Q: .*nope/)
    await expect(run('create table t (a int)', 'select * from t where a = $1')).rejects.toThrow(InputError)
    await expect(run('create table t (a int)', 'drop table t')).rejects.toThrow(/only SELECT/)
  }, 120_000)
})
