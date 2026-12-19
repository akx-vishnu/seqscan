import type { Input, Progress } from '../core/advisor'
import type { Report } from '../core/types'
import type { WorkerMessage } from './advisor.worker'

export interface Run {
  report: Promise<Report>
  cancel: () => void
}

export type Runner = (input: Input, onProgress: (p: Progress) => void) => Run

/** Every run gets a fresh worker and database, so nothing leaks between workloads. */
export const runInWorker: Runner = (input, onProgress) => {
  const worker = new Worker(new URL('./advisor.worker.ts', import.meta.url), { type: 'module' })
  const report = new Promise<Report>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if (data.kind === 'progress') return onProgress(data.progress)
      worker.terminate()
      if (data.kind === 'done') resolve(data.report)
      else reject(new Error(data.fixable ? data.message : `The sandbox failed: ${data.message}`))
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new Error('The database sandbox could not start. Check your connection and try again.'))
    }
    worker.postMessage(input)
  })
  return { report, cancel: () => worker.terminate() }
}
