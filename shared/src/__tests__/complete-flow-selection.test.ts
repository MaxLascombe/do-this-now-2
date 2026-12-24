import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import {
  optimisticCompleteTask,
  optimisticSnoozeTask,
  rollbackCompleteTask,
  selectionKey,
  taskKeys,
} from '../queries'
import type { Task } from '../types'
import { makeTask } from './_factories'

// A flowing Done must move the selection straight to the next task: a null
// pointer in between renders the Top Tasks picker for a request round-trip.

const a = makeTask({ id: 'a', title: 'A' })
const b = makeTask({ id: 'b', title: 'B' })
const c = makeTask({ id: 'c', title: 'C' })

function seed(top: Task[], selectedTaskId: string | null) {
  const qc = new QueryClient()
  qc.setQueryData(taskKeys.top, top)
  qc.setQueryData(taskKeys.list, top)
  qc.setQueryData(selectionKey, { selectedTaskId })
  return qc
}

const selected = (qc: QueryClient) =>
  qc.getQueryData<{ selectedTaskId: string | null }>(selectionKey)
    ?.selectedTaskId

describe('flowing Done ↔ selection pointer', () => {
  it('points selection at the next Top Task, never at null', async () => {
    const qc = seed([a, b, c], 'a')
    const seen: (string | null | undefined)[] = []
    const unsub = qc.getQueryCache().subscribe((e) => {
      if (e.query.queryKey[0] === selectionKey[0]) seen.push(selected(qc))
    })

    await optimisticCompleteTask(qc, { id: 'a', flow: true })
    unsub()

    expect(selected(qc)).toBe('b')
    expect(seen).not.toContain(null)
  })

  it('skips snoozed tasks, as the server does', async () => {
    const snoozed = makeTask({ id: 's', snooze: '2999-01-01T00:00:00Z' })
    const qc = seed([a, snoozed, c], 'a')

    await optimisticCompleteTask(qc, { id: 'a', flow: true })

    expect(selected(qc)).toBe('c')
  })

  it('clears the selection when nothing is left, so the picker shows', async () => {
    const qc = seed([a], 'a')

    await optimisticCompleteTask(qc, { id: 'a', flow: true })

    expect(selected(qc)).toBeNull()
  })

  it('leaves the selection alone for a non-flowing (row) Done', async () => {
    const qc = seed([a, b], 'b')

    await optimisticCompleteTask(qc, { id: 'a' })

    expect(selected(qc)).toBe('b')
  })

  it('restores the completed task as selected when the request fails', async () => {
    const qc = seed([a, b], 'a')

    const ctx = await optimisticCompleteTask(qc, { id: 'a', flow: true })
    rollbackCompleteTask(qc, ctx)

    expect(selected(qc)).toBe('a')
    expect(qc.getQueryData<Task[]>(taskKeys.top)?.map((t) => t.id)).toEqual([
      'a',
      'b',
    ])
  })
})

describe('flowing Snooze ↔ selection pointer', () => {
  const running = makeTask({
    id: 'a',
    timeframeType: 'fluid',
    timerStartedAt: new Date(),
  })

  it('points selection at the next Top Task while the clock runs', async () => {
    const qc = seed([running, b], 'a')

    await optimisticSnoozeTask(qc, { id: 'a', allSubtasks: true, flow: true })

    expect(selected(qc)).toBe('b')
  })

  it('exits to the picker when the clock was stopped', async () => {
    const qc = seed([a, b], 'a')

    await optimisticSnoozeTask(qc, { id: 'a', allSubtasks: true, flow: true })

    expect(selected(qc)).toBeNull()
  })

  it('restores the snoozed task as selected when the request fails', async () => {
    const qc = seed([running, b], 'a')

    const ctx = await optimisticSnoozeTask(qc, {
      id: 'a',
      allSubtasks: true,
      flow: true,
    })
    rollbackCompleteTask(qc, ctx)

    expect(selected(qc)).toBe('a')
  })
})

// A step Done that leaves only snoozed subtasks snoozes the task away: it
// leaves the Now view like a whole-task Snooze, so the prediction flows too.
describe('flowing step Done ↔ selection pointer', () => {
  const LATER = '2999-01-01T00:00:00Z'
  const withSubtasks = (subtasks: Task['subtasks']) =>
    makeTask({
      id: 't',
      title: 'T',
      timeframeType: 'fluid',
      timerStartedAt: new Date(),
      subtasks,
    })

  it('flows when the rest are snoozed (A, B snoozed; Done on C)', async () => {
    const t = withSubtasks([
      { title: 'A', done: false, snooze: LATER },
      { title: 'B', done: false, snooze: LATER },
      { title: 'C', done: false },
    ])
    const qc = seed([t, b], 't')

    const ctx = await optimisticCompleteTask(qc, { id: 't', flow: true })

    expect(ctx.flows).toBe(true)
    expect(selected(qc)).toBe('b')
    const top = qc.getQueryData<Task[]>(taskKeys.top) ?? []
    expect(top.find((x) => x.id === 'b')?.timerStartedAt).not.toBeNull()
    expect(top.find((x) => x.id === 't')?.timerStartedAt).toBeNull()
  })

  it('flows when the rest are done-plus-snoozed', async () => {
    const t = withSubtasks([
      { title: 'A', done: true },
      { title: 'B', done: false, snooze: LATER },
      { title: 'C', done: false },
    ])
    const qc = seed([t, b], 't')

    await optimisticCompleteTask(qc, { id: 't', flow: true })

    expect(selected(qc)).toBe('b')
  })

  it('stays on the task when a step Done keeps it active', async () => {
    const t = withSubtasks([
      { title: 'A', done: false },
      { title: 'B', done: false },
    ])
    const qc = seed([t, b], 't')

    const ctx = await optimisticCompleteTask(qc, { id: 't', flow: true })

    expect(ctx.flows).toBe(false)
    expect(selected(qc)).toBe('t')
  })

  it('mirror: snoozing the last actionable subtask (rest done) flows', async () => {
    const t = withSubtasks([
      { title: 'A', done: true },
      { title: 'C', done: false },
    ])
    const qc = seed([t, b], 't')

    await optimisticSnoozeTask(qc, { id: 't', flow: true })

    expect(selected(qc)).toBe('b')
  })
})
