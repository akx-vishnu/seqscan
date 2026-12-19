import { PGlite } from '@electric-sql/pglite'
import { advise, InputError, type Input, type Progress } from '../core/advisor'
import type { Report } from '../core/types'

export type WorkerMessage =
  | { kind: 'progress'; progress: Progress }
  | { kind: 'done'; report: Report }
  | { kind: 'error'; message: string; fixable: boolean }

const post = (m: WorkerMessage) => self.postMessage(m)

self.onmessage = async (event: MessageEvent<Input>) => {
  try {
    post({ kind: 'progress', progress: { phase: 'schema', message: 'Starting Postgres', done: 0, total: 1 } })
    const db = await PGlite.create()
    const report = await advise(db, event.data, { onProgress: (progress) => post({ kind: 'progress', progress }) })
    post({ kind: 'done', report })
  } catch (e) {
    post({ kind: 'error', message: e instanceof Error ? e.message : String(e), fixable: e instanceof InputError })
  }
}
