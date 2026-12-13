import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import {
  registerTimerMutationDefaults,
  selectionKey,
  timerMutationKey,
} from '../queries'
import type { ApiClient } from '../api-client'

// Starting a timer selects the task. The pointer is written optimistically and
// again once the server commits — these guard the ordering that broke the
// Focus View: a selection GET issued before the start committed would land
// afterwards carrying the old null pointer.

const fakeApi = () =>
  ({
    tasks: { complete: vi.fn(), timer: vi.fn() },
  }) as unknown as ApiClient

const serverTask = { id: 'keeper-1', timeframeType: 'fluid', timeFrame: 0 }

// The registered defaults are invoked directly, so the callbacks are narrowed
// to just the arguments these tests supply.
type TimerDefaults = {
  onMutate: (vars: unknown) => Promise<unknown>
  onSuccess: (data: unknown, vars: unknown, ctx: unknown) => Promise<unknown>
}

function defaultsFor(qc: QueryClient): TimerDefaults {
  registerTimerMutationDefaults(qc, fakeApi())
  const d = qc.getMutationDefaults([...timerMutationKey])
  if (!d.onMutate || !d.onSuccess) throw new Error('timer defaults missing')
  return d as unknown as TimerDefaults
}

describe('timer start ↔ selection pointer', () => {
  it('optimistically points selection at the task the user acted on', async () => {
    const qc = new QueryClient()
    const d = defaultsFor(qc)

    await d.onMutate({ id: 'child-1', action: { kind: 'start' } })

    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: 'child-1',
    })
  })

  it('writes the pointer synchronously, before onMutate yields', () => {
    // Callers navigate Home the instant mutate() returns, which is after only
    // onMutate's synchronous prefix. If the pointer were written after an
    // await, the Focus View would mount on a stale pointer and refetch.
    const qc = new QueryClient()
    const d = defaultsFor(qc)
    qc.setQueryData(selectionKey, { selectedTaskId: null })

    void d.onMutate({ id: 'child-1', action: { kind: 'start' } })

    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: 'child-1',
    })
  })

  it('re-asserts the pointer on success, overriding a stale null that raced it', async () => {
    const qc = new QueryClient()
    const d = defaultsFor(qc)
    const vars = { id: 'child-1', action: { kind: 'start' } }

    const ctx = await d.onMutate(vars)
    // A selection GET issued before the start committed resolves now, writing
    // the pointer the server held *before* the start landed.
    qc.setQueryData(selectionKey, { selectedTaskId: null })

    await d.onSuccess(serverTask, vars, ctx)

    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: 'child-1',
    })
  })

  it('leaves the pointer alone for a pause', async () => {
    const qc = new QueryClient()
    const d = defaultsFor(qc)
    qc.setQueryData(selectionKey, { selectedTaskId: 'child-1' })
    const vars = { id: 'child-1', action: { kind: 'pause' } }

    const ctx = await d.onMutate(vars)
    await d.onSuccess(serverTask, vars, ctx)

    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: 'child-1',
    })
  })

  it('moves the started task to the head of Jump Back In, so the one left shows first', async () => {
    const qc = new QueryClient()
    const d = defaultsFor(qc)
    const it = (id: string) => ({ id, emoji: '🧪', title: id })
    qc.setQueryData(selectionKey, {
      selectedTaskId: 'a',
      jumpBack: [it('a'), it('b'), it('c')],
    })

    await d.onMutate({ id: 'c', action: { kind: 'start' } })

    expect(qc.getQueryData(selectionKey)).toEqual({
      selectedTaskId: 'c',
      jumpBack: [it('c'), it('a'), it('b')],
    })
  })
})
