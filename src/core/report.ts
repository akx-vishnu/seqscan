import { ms, bytes, speedup } from './format'
import { ident } from './sql'
import type { Report } from './types'

/** A ready-to-review migration. CONCURRENTLY statements must run outside a transaction. */
export function migrationSql(report: Report): string {
  if (report.recommendations.length === 0) return '-- No index was worth adding for this workload.\n'
  const up = report.recommendations.map(
    (r) => `-- ${r.candidate.reason}; ${bytes(r.sizeBytes)} on the sample data\n${r.sql}`,
  )
  const down = report.recommendations.map((r) => `-- DROP INDEX CONCURRENTLY ${ident(r.candidate.name)};`)
  return [
    '-- Suggested by SeqScan from measurements on synthetic data.',
    '-- Run outside a transaction, then confirm with EXPLAIN on your real database.',
    '',
    up.join('\n\n'),
    '',
    '-- Rollback',
    ...down,
    '',
  ].join('\n')
}

export function markdownReport(report: Report): string {
  const lines = [
    '## SeqScan report',
    '',
    `Weighted workload time: ${ms(report.beforeMs)} to ${ms(report.afterMs)} (${speedup(report.beforeMs, report.afterMs)}).`,
    '',
    '| Query | Before | After | Pages read |',
    '|---|---|---|---|',
    ...report.queries.map(
      (q) =>
        `| ${q.query.label.replaceAll('|', '\\|')} | ${ms(q.before.timeMs)} | ${ms(q.after.timeMs)} | ${q.before.buffers} to ${q.after.buffers} |`,
    ),
    '',
  ]
  if (report.recommendations.length) lines.push('```sql', ...report.recommendations.map((r) => r.sql), '```', '')
  if (report.audit.length) {
    lines.push('Existing indexes to review:', '', ...report.audit.map((a) => `- \`${a.index}\`: ${a.detail}`), '')
  }
  lines.push('Measured in the browser on synthetic data. Confirm on your own database before deploying.')
  return lines.join('\n')
}
