import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { betweenShouldRun } from '../between'
import {
  optimisticCompleteTask,
  optimisticDeleteTask,
  optimisticSnoozeTask,
  optimisticUnselect,
  rollbackClock,
  rollbackCompleteTask,
  selectionKey,
  settleClockInCache,
  taskKeys,
} from '../queries'
import type { SelectionResult } from '../api-client'
import type { BetweenState } from '../between'
import type { Task } from '../types'
import { makeTask } from './_factories'

// The clock-keeps-running rule (ADR-0009): after a task action, if no task
// timer runs, Between Time does — predicted in the caches so Home never shows
// "no timer" before the server's echo. Mirrors the server's settleClockTx
// (web/src/server/lib/__tests__/clock-keeps-running.test.ts).

const IDLE: BetweenState = { startedAt: null, accumulatedSeconds: 0 }
const startedAgo = (min: number) => new Date(Date.now() - min * 60_000)

describe('betweenShouldRun', () => {
  const base = { selected: false, clockWasRunning: false, between: IDLE }

  it('starts from idle', () => {
    expect(betweenShouldRun(base)).toBe(true)
  })

  it('never runs while a task is Selected (running or paused)', () => {
    expect(betweenShouldRun({ ...base, selected: true })).toBe(false)
    expect(
      betweenShouldRun({ ...base, selected: true, clockWasRunning: true }),
    ).toBe(false)
  })

  it('keeps an already-running Between Time', () => {
    expect(
      betweenShouldRun({
        ...base,
        between: { startedAt: startedAgo(2), accumulatedSeconds: 0 },
      }),
    ).toBe(true)
  })

  it('respects a Between Time the user paused (a paused bank)…', () => {
    expect(
      betweenShouldRun({
        ...base,
        between: { startedAt: null, accumulatedSeconds: 120 },
      }),
    ).toBe(false)
  })

  it('…unless a running clock is the one leaving: it carries on', () => {
    expect(
      betweenShouldRun({
        ...base,
        clockWasRunning: true,
        between: { startedAt: null, accumulatedSeconds: 120 },
      }),
    ).toBe(true)
  })
})

function seed(
  tasks: Task[],
  selectedTaskId: string | null,
  between: BetweenState = IDLE,
) {
  const qc = new QueryClient()
  qc.setQueryData(taskKeys.top, tasks)
  qc.setQueryData(taskKeys.list, tasks)
  for (const t of tasks) qc.setQueryData(taskKeys.one(t.id), t)
  qc.setQueryData<SelectionResult>(selectionKey, { selectedTaskId, between })
  return qc
}

const sel = (qc: QueryClient) => qc.getQueryData<SelectionResult>(selectionKey)
const betweenOf = (qc: QueryClient) => sel(qc)?.between ?? IDLE
// Any task timer running in any cache the UI reads (lists and per-task).
const anyTaskRunning = (qc: QueryClient) =>
  [
    ...(qc.getQueryData<Task[]>(taskKeys.top) ?? []),
    ...(qc.getQueryData<Task[]>(taskKeys.list) ?? []),
    ...qc
      .getQueryCache()
      .findAll({ queryKey: ['tasks', 'get'] })
      .map((q) => q.state.data as Task | undefined),
  ].some((t) => t?.timerStartedAt)

// Every cache write while `run` executes must leave some clock running.
async function expectNoGap(qc: QueryClient, run: () => Promise<unknown>) {
  const gaps: string[] = []
  const unsub = qc.getQueryCache().subscribe((e) => {
    if (e.type !== 'updated') return
    if (!betweenOf(qc).startedAt && !anyTaskRunning(qc)) {
      gaps.push(String(e.query.queryKey))
    }
  })
  await run()
  unsub()
  expect(gaps).toEqual([])
}

const a = makeTask({ id: 'a', title: 'A' })
const b = makeTask({ id: 'b', title: 'B' })
const running = (t: Task, min = 5) => ({
  ...t,
  timerStartedAt: startedAgo(min),
  timerAccumulatedSeconds: 0,
})
const pausedWith = (t: Task, seconds: number) => ({
  ...t,
  timerStartedAt: null,
  timerAccumulatedSeconds: seconds,
})

describe('settleClockInCache', () => {
  it('idle → starts Between Time', () => {
    const qc = seed([a], null)
    settleClockInCache(qc, false)
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Between Time already running → the very same start and bank', () => {
    const between = { startedAt: startedAgo(3), accumulatedSeconds: 40 }
    const qc = seed([a], null, between)
    settleClockInCache(qc, true)
    expect(betweenOf(qc)).toEqual(between)
  })

  it('paused Between Time (the user paused it) → left paused', () => {
    const between = { startedAt: null, accumulatedSeconds: 120 }
    const qc = seed([a], null, between)
    settleClockInCache(qc, false)
    expect(betweenOf(qc)).toEqual(between)
  })

  it('a paused Selected Task → nothing starts (its Pause stands)', () => {
    const qc = seed([pausedWith(a, 60)], 'a')
    settleClockInCache(qc, false)
    expect(betweenOf(qc).startedAt).toBeNull()
  })

  it('rolls back exactly', () => {
    const qc = seed([running(a)], 'a')
    const before = sel(qc)
    const snap = settleClockInCache(qc, true, { leaveIds: ['a'] })
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(anyTaskRunning(qc)).toBe(false)
    rollbackClock(qc, snap)
    expect(sel(qc)).toEqual(before)
    expect(anyTaskRunning(qc)).toBe(true)
  })
})

describe('Now-page actions predict Between Time', () => {
  it('row Snooze from idle', async () => {
    const qc = seed([a, b], null)
    await optimisticSnoozeTask(qc, { id: 'a', allSubtasks: true })
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Focus View Snooze of a paused task: unselects and starts Between Time', async () => {
    const qc = seed([pausedWith(a, 30), b], 'a')
    await optimisticSnoozeTask(qc, { id: 'a', allSubtasks: true, flow: true })
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Focus View Done, running, nothing to flow to: no gap', async () => {
    const qc = seed([running(a)], 'a')
    await expectNoGap(qc, () =>
      optimisticCompleteTask(qc, { id: 'a', flow: true }),
    )
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Focus View Done flowing to a next task: that task runs, no Between Time', async () => {
    const qc = seed([running(a), b], 'a')
    await optimisticCompleteTask(qc, { id: 'a', flow: true })
    expect(sel(qc)?.selectedTaskId).toBe('b')
    expect(betweenOf(qc).startedAt).toBeNull()
  })

  it('row Done of the running Selected Task (Tasks page): no gap', async () => {
    const qc = seed([running(a), b], 'a')
    await expectNoGap(qc, () => optimisticCompleteTask(qc, { id: 'a' }))
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('a Subtask Done keeps the task Selected: nothing starts', async () => {
    const withSubs = pausedWith(
      makeTask({
        id: 'a',
        subtasks: [
          { title: 'one', done: false },
          { title: 'two', done: false },
        ],
      }),
      0,
    )
    const qc = seed([withSubs], 'a')
    await optimisticCompleteTask(qc, { id: 'a' })
    expect(sel(qc)?.selectedTaskId).toBe('a')
    expect(betweenOf(qc).startedAt).toBeNull()
  })

  it('an action on another task leaves a running task timer alone', async () => {
    const qc = seed([running(a), b], 'a')
    await optimisticSnoozeTask(qc, { id: 'b', allSubtasks: true })
    expect(sel(qc)?.selectedTaskId).toBe('a')
    expect(anyTaskRunning(qc)).toBe(true)
    expect(betweenOf(qc).startedAt).toBeNull()
  })

  it('Delete of the paused Selected Task carries its time into running Between Time', async () => {
    const qc = seed([pausedWith(a, 90), b], 'a')
    await optimisticDeleteTask(qc, 'a')
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(betweenOf(qc).startedAt).not.toBeNull()
    expect(betweenOf(qc).accumulatedSeconds).toBe(90)
  })

  it('Return from a paused task starts Between Time', async () => {
    const qc = seed([pausedWith(a, 30)], 'a')
    await optimisticUnselect(qc)
    expect(sel(qc)?.selectedTaskId).toBeNull()
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Return from a running task: no gap, its timer banked', async () => {
    const qc = seed([running(a)], 'a')
    await expectNoGap(qc, () => optimisticUnselect(qc))
    expect(anyTaskRunning(qc)).toBe(false)
    expect(qc.getQueryData<Task>(taskKeys.one('a'))?.timerStartedAt).toBeNull()
  })

  it('Between Time running → row Snooze keeps its start', async () => {
    const between = { startedAt: startedAgo(4), accumulatedSeconds: 10 }
    const qc = seed([a, b], null, between)
    await optimisticSnoozeTask(qc, { id: 'a', allSubtasks: true })
    expect(betweenOf(qc)).toEqual(between)
  })

  it('a failed Done rolls the predicted Between Time back', async () => {
    const qc = seed([running(a)], 'a')
    const before = sel(qc)
    const ctx = await optimisticCompleteTask(qc, { id: 'a', flow: true })
    rollbackCompleteTask(qc, ctx)
    expect(sel(qc)).toEqual(before)
  })
})
