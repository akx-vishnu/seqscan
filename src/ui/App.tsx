import { useEffect, useRef, useState } from 'react'
import type { Input, Progress } from '../core/advisor'
import { EXAMPLE } from '../core/example'
import { decodeWorkload, encodeWorkload } from '../core/share'
import type { Report } from '../core/types'
import { runInWorker, type Run, type Runner } from '../worker/run'
import { Editor } from './Editor'
import { Footer } from './Footer'
import { Results } from './Results'

type State =
  | { status: 'idle' }
  | { status: 'running'; progress: Progress | null; log: string[] }
  | { status: 'done'; report: Report; input: Input }
  | { status: 'error'; message: string }

export function App({ runner = runInWorker }: { runner?: Runner }) {
  const [input, setInput] = useState<Input>(EXAMPLE)
  const [state, setState] = useState<State>({ status: 'idle' })
  const [notice, setNotice] = useState('')
  const run = useRef<Run | null>(null)
  const output = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const encoded = new URLSearchParams(location.hash.slice(1)).get('w')
    if (!encoded) return
    decodeWorkload(encoded).then(
      (shared) => {
        setInput(shared)
        setNotice('Loaded a shared workload. Read it, then run it.')
      },
      (e: Error) => setNotice(e.message),
    )
  }, [])

  useEffect(() => () => run.current?.cancel(), [])

  const start = () => {
    run.current?.cancel()
    setState({ status: 'running', progress: null, log: [] })
    const current = runner(input, (progress) =>
      setState((s) =>
        s.status === 'running' ? { status: 'running', progress, log: [...s.log, progress.message].slice(-6) } : s,
      ),
    )
    run.current = current
    current.report.then(
      (report) => {
        if (run.current !== current) return
        setState({ status: 'done', report, input })
      },
      (e: Error) => {
        if (run.current === current) setState({ status: 'error', message: e.message })
      },
    )
    output.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }

  const cancel = () => {
    run.current?.cancel()
    run.current = null
    setState({ status: 'idle' })
  }

  const share = async () => {
    const url = `${location.origin}${location.pathname}#w=${await encodeWorkload(input)}`
    try {
      await navigator.clipboard.writeText(url)
      setNotice('Link copied. The workload is inside the link itself; nothing was uploaded.')
    } catch {
      history.replaceState(null, '', url)
      setNotice('The link is now in your address bar. Copy it from there.')
    }
  }

  const running = state.status === 'running'
  const stale = state.status === 'done' && state.input !== input

  return (
    <>
      <header className="top">
        <a className="brand" href="/">
          <img src="/icon.svg" alt="" width="28" height="28" />
          SeqScan
        </a>
        <span className="tagline">Postgres index advisor that runs in your browser</span>
      </header>
      <main>
        <div className="intro">
          <h1>
            Don&rsquo;t guess which index to add. <em>Build each one and measure it.</em>
          </h1>
          <p>
            SeqScan starts a real Postgres inside this tab, fills your schema with sample rows, builds candidate indexes
            one by one and keeps only those that make your queries faster. No database connection, no sign-up, and your
            SQL never leaves your machine.
          </p>
        </div>

        <Editor input={input} onChange={setInput} disabled={running} />

        <div className="runbar">
          {running ? (
            <button type="button" className="ghost" onClick={cancel}>
              Stop
            </button>
          ) : (
            <button type="button" className="primary big" onClick={start}>
              Find indexes
            </button>
          )}
          <button type="button" className="ghost" onClick={share} disabled={running}>
            Share workload
          </button>
          <button type="button" className="ghost" onClick={() => setInput(EXAMPLE)} disabled={running}>
            Reset to example
          </button>
          <p role="status" className="notice">
            {notice}
          </p>
        </div>

        <div ref={output}>
          {state.status === 'running' && (
            <section className="progress" aria-label="Progress">
              <p role="status">{state.progress?.message ?? 'Starting Postgres'}</p>
              <progress
                max={state.progress?.total ?? 1}
                value={state.progress && state.progress.total > 1 ? state.progress.done : undefined}
              />
              <ol aria-hidden="true">
                {state.log.slice(0, -1).map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
            </section>
          )}
          {state.status === 'error' && (
            <div className="error" role="alert">
              <strong>That did not run.</strong>
              <p>{state.message}</p>
            </div>
          )}
          {state.status === 'done' && (
            <>
              {stale && <p className="stale">You changed the workload. Run again to update these results.</p>}
              <Results report={state.report} />
            </>
          )}
          {state.status === 'idle' && (
            <p className="empty">Press Find indexes to run the example shop, or paste your own schema first.</p>
          )}
        </div>

        <section className="method" aria-labelledby="method">
          <h2 id="method">What it does, and what it cannot know</h2>
          <ol>
            <li>Plans your queries and reads which columns are filtered, joined and sorted.</li>
            <li>Generates skewed sample data that contains the values your queries look for.</li>
            <li>Builds single, composite, partial, expression and covering indexes, and times each with EXPLAIN ANALYZE.</li>
            <li>Picks a small set that works together, then checks size and write cost.</li>
          </ol>
          <p>
            The data is synthetic and the engine runs in WebAssembly, so compare the numbers with each other, not with
            production. Your real data distribution can change the answer: check the plan on your own database before
            shipping an index.
          </p>
        </section>
      </main>
      <Footer />
    </>
  )
}
