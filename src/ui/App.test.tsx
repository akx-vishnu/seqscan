// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toPlanNode } from '../core/plan'
import type { Report } from '../core/types'
import type { Runner } from '../worker/run'
import { App } from './App'

const plan = toPlanNode({ 'Node Type': 'Seq Scan', 'Relation Name': 'orders' })
const measurement = { timeMs: 10, buffers: 5, cost: 1, plan }
const report: Report = {
  rowCounts: [{ table: 'orders', rows: 100 }],
  queries: [
    {
      query: { id: 'q1', label: 'History', sql: '', weight: 1 },
      before: measurement,
      after: { ...measurement, timeMs: 1 },
    },
  ],
  recommendations: [],
  rejected: [],
  audit: [],
  beforeMs: 10,
  afterMs: 1,
  beforeBuffers: 5,
  afterBuffers: 1,
  elapsedMs: 100,
}

afterEach(cleanup)

describe('App', () => {
  it('runs a workload, shows results and marks them stale after an edit', async () => {
    const runner: Runner = () => ({ report: Promise.resolve(report), cancel: vi.fn() })
    render(<App runner={runner} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Find indexes' })))
    expect(screen.getByText('No new index is worth adding.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Schema SQL'), { target: { value: 'create table t (a int)' } })
    expect(screen.getByText(/Run again/)).toBeTruthy()
  })

  it('shows the error and lets a run be stopped', async () => {
    const cancel = vi.fn()
    let fail = false
    const runner: Runner = () => ({
      report: fail ? Promise.reject(new Error('Schema error at "x"')) : new Promise(() => {}),
      cancel,
    })
    render(<App runner={runner} />)
    fireEvent.click(screen.getByRole('button', { name: 'Find indexes' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(cancel).toHaveBeenCalled()
    fail = true
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Find indexes' })))
    expect(screen.getByRole('alert').textContent).toContain('Schema error')
  })

  it('credits the author with safe external links', () => {
    render(<App />)
    const github = screen.getByRole('link', { name: 'akx-vishnu on GitHub' })
    expect(github.getAttribute('href')).toBe('https://github.com/akx-vishnu')
    expect(screen.getByRole('link', { name: 'Akshaj V Nair' }).getAttribute('target')).toBe('_blank')
  })
})
