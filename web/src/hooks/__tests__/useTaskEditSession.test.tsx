// @vitest-environment jsdom
import { ApiProvider } from '@dtn/shared/api-client'
import { taskKeys } from '@dtn/shared/queries'
import { useTaskEditSession } from '@dtn/shared/use-task-edit'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import type { Task } from '@dtn/shared/types'
import type { ApiClient } from '@dtn/shared/api-client'

const task = (over: Partial<Task> = {}): Task => ({
  id: 't1',
  userId: 'u1',
  title: 'Cached title',
  emoji: '📝',
  due: '2026-5-1',
  dueTime: null,
  strictDeadline: false,
  canDoEarly: true,
  surface: 'anytime',
  repeat: 'No Repeat',
  repeatInterval: 1,
  repeatUnit: 'day',
  repeatWeekdays: [false, false, false, false, false, false, false],
  timeFrame: 30,
  timekeeperId: null,
  timeframeType: 'fluid',
  rolling: false,
  timerStartedAt: null,
  timerAccumulatedSeconds: 0,
  measurementCount: 0,
  snooze: null,
  snoozeCount: 0,
  tags: [],
  subtasks: [],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
})

// A server whose copy of the task can change under the client.
function setup(cached: Task, server: { current: Task }) {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: 5 * 60 * 1000, retry: false } },
  })
  qc.setQueryData(taskKeys.one(cached.id), cached)
  let gets = 0
  const api = {
    tasks: {
      get: () => {
        gets++
        return Promise.resolve(server.current)
      },
    },
  } as unknown as ApiClient
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <ApiProvider value={api}>{children}</ApiProvider>
    </QueryClientProvider>
  )
  const hook = renderHook(() => useTaskEditSession(cached.id), { wrapper })
  return { ...hook, qc, gets: () => gets }
}

describe('useTaskEditSession', () => {
  it('refetches on open even inside the stale window, and refills a pristine form', async () => {
    const server = { current: task({ title: 'Edited elsewhere' }) }
    const { result, gets } = setup(task(), server)

    // Cached copy shows at once, flagged as syncing.
    expect(result.current.seed?.title).toBe('Cached title')
    expect(result.current.isRefreshing).toBe(true)
    const firstKey = result.current.formKey

    await waitFor(() => expect(result.current.isRefreshing).toBe(false))
    expect(gets()).toBe(1)
    expect(result.current.seed?.title).toBe('Edited elsewhere')
    expect(result.current.formKey).not.toBe(firstKey)
  })

  it('never refills a form the user has changed, and merges on save', async () => {
    const server = {
      current: task({
        title: 'Edited elsewhere',
        subtasks: [{ title: 'a', done: true }],
      }),
    }
    const { result } = setup(
      task({ subtasks: [{ title: 'a', done: false }] }),
      server,
    )
    act(() => result.current.setDirty(true))
    const key = result.current.formKey

    await waitFor(() => expect(result.current.isRefreshing).toBe(false))
    expect(result.current.formKey).toBe(key)
    expect(result.current.seed?.title).toBe('Cached title')

    // The user only changed the time frame; everything else must come
    // from the fresh server copy, not the stale one the form shows.
    const saved = result.current.resolveSubmit({
      title: 'Cached title',
      emoji: '📝',
      due: '2026-5-1',
      dueTime: null,
      strictDeadline: false,
      canDoEarly: true,
      surface: 'counting',
      repeat: 'No Repeat',
      repeatInterval: 1,
      repeatUnit: 'day',
      repeatWeekdays: [false, false, false, false, false, false, false],
      timeFrame: 45,
      timekeeperId: null,
      timeframeType: 'fluid',
      rolling: false,
      repeatExceptions: [],
      subtasks: [{ title: 'a', done: false }],
      tags: [],
    })
    expect(saved.timeFrame).toBe(45)
    expect(saved.title).toBe('Edited elsewhere')
    expect(saved.subtasks).toEqual([{ title: 'a', done: true }])
  })

  it("doesn't remount the form for timer-only changes", async () => {
    const server = {
      current: task({
        timerStartedAt: new Date(),
        timerAccumulatedSeconds: 60,
      }),
    }
    const { result } = setup(task(), server)
    const key = result.current.formKey
    await waitFor(() => expect(result.current.isRefreshing).toBe(false))
    expect(result.current.formKey).toBe(key)
  })
})
