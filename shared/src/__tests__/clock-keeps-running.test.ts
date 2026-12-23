import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import {
  anyTaskTimerCached,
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

// The clock-keeps-running rule (ADR-0009): after a task action, if nothing is
// Selected, Between Time runs — predicted in the caches so Home never shows
// "no timer" before the server's echo. Mirrors the server's settleClockTx
// (web/src/server/lib/__tests__/clock-keeps-running.test.ts).

const IDLE: BetweenState = { startedAt: null, accumulatedSeconds: 0 }
const startedAgo = (min: number) => new Date(Date.now() - min * 60_000)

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
    settleClockInCache(qc)
    expect(betweenOf(qc).startedAt).not.toBeNull()
  })

  it('Between Time already running → the very same start and bank', () => {
    const between = { startedAt: startedAgo(3), accumulatedSeconds: 40 }
    const qc = seed([a], null, between)
    settleClockInCache(qc)
    expect(betweenOf(qc)).toEqual(between)
  })

  it('paused Between Time → a task action resumes it, keeping its bank', () => {
    const qc = seed([a], null, { startedAt: null, accumulatedSeconds: 120 })
    settleClockInCache(qc)
    expect(betweenOf(qc).startedAt).not.toBeNull()
    expect(betweenOf(qc).accumulatedSeconds).toBe(120)
  })

  it('a paused Selected Task → its timer restarts, time kept, no Between Time', () => {
    const qc = seed([pausedWith(a, 60)], 'a')
    settleClockInCache(qc)
    const row = qc.getQueryData<Task>(taskKeys.one('a'))
    expect(row?.timerStartedAt).not.toBeNull()
    expect(row?.timerAccumulatedSeconds).toBe(60)
    expect(qc.getQueryData<Task[]>(taskKeys.top)?.[0].timerStartedAt).not.toBeNull()
    expect(betweenOf(qc).startedAt).toBeNull()
  })

  it("a paused Selected Child → its Keeper's timer restarts", () => {
    const keeper = pausedWith(makeTask({ id: 'k', title: 'Read' }), 30)
    const child = makeTask({ id: 'c', title: 'Ch. 1', timekeeperId: 'k' })
    const qc = seed([child, keeper], 'c')
    settleClockInCache(qc)
    expect(qc.getQueryData<Task>(taskKeys.one('k'))?.timerStartedAt).not.toBeNull()
    expect(qc.getQueryData<Task>(taskKeys.one('c'))?.timerStartedAt).toBeNull()
  })

  it('a running Selected Task → left exactly as it is', () => {
    const r = running(a)
    const qc = seed([r], 'a')
    settleClockInCache(qc)
    expect(qc.getQueryData<Task>(taskKeys.one('a'))).toEqual(r)
  })

  it('rolls back exactly', () => {
    const qc = seed([running(a)], 'a')
    const before = sel(qc)
    const snap = settleClockInCache(qc, { leaveIds: ['a'] })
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

  it('a Subtask Done keeps the task Selected and restarts its timer', async () => {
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
    expect(anyTaskRunning(qc)).toBe(true)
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

  it('an action on another task restarts the paused Selected Task', async () => {
    const qc = seed([pausedWith(a, 10), b], 'a')
    await optimisticSnoozeTask(qc, { id: 'b', allSubtasks: true })
    expect(sel(qc)?.selectedTaskId).toBe('a')
    expect(qc.getQueryData<Task>(taskKeys.one('a'))?.timerStartedAt).not.toBeNull()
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

// Opening the editor from the Now page starts the edited task's timer only
// while no task timer runs: a running one is never replaced.
describe('opening the editor (anyTaskTimerCached)', () => {
  it('idle → the edited task may start', () => {
    expect(anyTaskTimerCached(seed([a, b], null))).toBe(false)
  })

  it('Between Time running → may start (it takes Between Time)', () => {
    const qc = seed([a], null, { startedAt: startedAgo(1), accumulatedSeconds: 0 })
    expect(anyTaskTimerCached(qc)).toBe(false)
  })

  it('a paused Selected Task → may start', () => {
    expect(anyTaskTimerCached(seed([pausedWith(a, 30), b], 'a'))).toBe(false)
  })

  it('another task running → blocked, its timer stays', () => {
    expect(anyTaskTimerCached(seed([running(a), b], 'a'))).toBe(true)
  })

  it("a Keeper running only in its per-task cache → blocked", () => {
    const qc = seed([b], null)
    qc.setQueryData(taskKeys.one('k'), running(makeTask({ id: 'k' })))
    expect(anyTaskTimerCached(qc)).toBe(true)
  })
})
