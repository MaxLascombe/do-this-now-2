import { useAuth } from '@clerk/clerk-expo'
import {
  AUTO_COMPLETE_HEADER,
  ApiError,
  apiErrorFromResponse,
  type CompleteTaskResult,
  ApiProvider,
  type ApiClient,
  type SelectionResult,
  type SnoozeBaseline,
  type SnoozeTaskResult,
  type TimerResult,
} from '@dtn/shared/api-client'
import type { BetweenState } from '@dtn/shared/between'
import { TOKEN_TIMEOUT_MS, withTimeout } from '@dtn/shared/boot'
import { getTzOffsetMin } from '@dtn/shared/time'
import { UndoProvider } from '@dtn/shared/undo'
import type { Goal, GoalTime } from '@dtn/shared/goals'
import type { UserSettings } from '@dtn/shared/settings'
import type { HistoryEntry, StatsResult, Task } from '@dtn/shared/types'
import { type ReactNode, useMemo } from 'react'

import { getLockScreenDeviceToken } from './lockscreen'
import { QueryProvider } from './query-client'

// ADR-0007: the sign-in screen may only appear on a definitive revocation
// signal. Track consecutive unauthenticated API responses to requests that
// CARRIED a token; any success resets the count. SignedOutOverlay subscribes.
// Requests made while Clerk has no token (the resume flicker) never reach
// the server and never count — a 401 we caused by sending no token says
// nothing about the session.
let consecutiveAuthFailures = 0
const authFailureListeners = new Set<(n: number) => void>()
const setAuthFailures = (n: number) => {
  if (n === consecutiveAuthFailures) return
  consecutiveAuthFailures = n
  authFailureListeners.forEach((cb) => cb(n))
}
export const getAuthFailureCount = () => consecutiveAuthFailures
export const resetAuthFailures = () => setAuthFailures(0)
export function onAuthFailureCount(cb: (n: number) => void): () => void {
  authFailureListeners.add(cb)
  return () => authFailureListeners.delete(cb)
}

const BASE_URL = process.env.EXPO_PUBLIC_API_URL!
if (!BASE_URL) {
  console.warn('EXPO_PUBLIC_API_URL not set; API calls will fail')
}

type FetchInit = Omit<RequestInit, 'body'> & { body?: unknown }

async function jsonFetch<T>(
  token: string | null,
  path: string,
  init: FetchInit = {},
): Promise<T> {
  // Identifies this phone as the action's origin so the server skips its
  // push-to-start (the app mirrors the Live Activity locally).
  const originDevice = getLockScreenDeviceToken()
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      // Send the client's local TZ on every request so the server can bracket
      // "today" / day boundaries correctly without each route accepting it as
      // a separate parameter.
      'X-Tz-Offset': String(getTzOffsetMin()),
      [AUTO_COMPLETE_HEADER]: '1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(originDevice ? { 'X-Lockscreen-Device': originDevice } : {}),
      ...(init.headers ?? {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  if (!res.ok) {
    const err = apiErrorFromResponse(res.status, res.statusText, await res.text())
    if (err.code === 'unauthenticated') {
      setAuthFailures(consecutiveAuthFailures + 1)
    }
    throw err
  }
  setAuthFailures(0)
  return res.json() as Promise<T>
}

function createMobileApi(getToken: () => Promise<string | null>): ApiClient {
  const call = async <T,>(path: string, init?: FetchInit): Promise<T> => {
    const token = await withTimeout(
      getToken(),
      TOKEN_TIMEOUT_MS,
      () => new ApiError({ code: 'auth_unavailable', status: 0 }),
    )
    if (!token) {
      // Clerk is mid-refresh or momentarily signed out. Don't send a
      // token-less request the server is guaranteed to 401; React Query
      // retries, and cached data stays on screen meanwhile.
      throw new ApiError({ code: 'no_session_token', status: 0 })
    }
    return jsonFetch<T>(token, path, init)
  }

  return {
    tasks: {
      list: () => call<Task[]>('/api/tasks'),
      listTop: () => call<Task[]>('/api/tasks?sort=top'),
      get: (id) => call<Task>(`/api/tasks/${id}`),
      create: (input) =>
        call<Task>('/api/tasks', { method: 'POST', body: input }),
      update: (id, input) =>
        call<Task>(`/api/tasks/${id}`, { method: 'PUT', body: input }),
      delete: (id) =>
        call<Record<string, never>>(`/api/tasks/${id}`, { method: 'DELETE' }),
      complete: (id, opts) =>
        call<CompleteTaskResult>(`/api/tasks/${id}/complete`, {
          method: 'POST',
          body: {
            countMeasurement: opts?.countMeasurement ?? true,
            keepSelection: opts?.keepSelection ?? false,
            flow: opts?.flow ?? false,
          },
        }),
      snooze: (id, opts) =>
        call<SnoozeTaskResult>(`/api/tasks/${id}/snooze`, {
          method: 'POST',
          body: { allSubtasks: opts?.allSubtasks ?? false, flow: opts?.flow ?? false },
        }),
      unsnooze: (id, opts) =>
        call<Task>(`/api/tasks/${id}/unsnooze`, {
          method: 'POST',
          body: { reselect: opts?.reselect ?? false, undo: opts?.undo ?? false },
        }),
      snoozeMany: (ids) =>
        call<{ count: number }>('/api/tasks/snooze-many', {
          method: 'POST',
          body: { ids },
        }),
      suggestEmojis: (title) =>
        call<string[]>('/api/tasks/suggest-emojis', {
          method: 'POST',
          body: { title },
        }),
      timer: (id, action) =>
        call<TimerResult>(`/api/tasks/${id}/timer`, {
          method: 'POST',
          body: action,
        }),
    },
    selection: {
      get: () => call<SelectionResult>('/api/selection'),
      unselect: () =>
        call<SelectionResult>('/api/selection', { method: 'DELETE' }),
      between: (action) =>
        call<BetweenState>('/api/selection/between', {
          method: 'POST',
          body: action,
        }),
      keepClock: (editingTaskId) =>
        call<SelectionResult>('/api/selection/clock', {
          method: 'POST',
          body: { editingTaskId },
        }),
    },
    history: {
      forDate: (date) => call<HistoryEntry[]>(`/api/history/${date}`),
      undo: (historyId, opts) =>
        call<Task>(`/api/history/${historyId}/undo`, {
          method: 'POST',
          body: { reselect: opts?.reselect ?? false },
        }),
    },
    progress: {
      today: () => call(`/api/progress/today`),
      recap: () => call(`/api/progress/recap`),
    },
    goals: {
      list: () => call<Goal[]>('/api/goals'),
      create: (name) =>
        call<Goal>('/api/goals', { method: 'POST', body: { name } }),
      update: (id, patch) =>
        call<Goal>(`/api/goals/${id}`, { method: 'PATCH', body: patch }),
      time: () => call<GoalTime[]>('/api/goals/time'),
    },
    settings: {
      get: () => call<UserSettings>('/api/settings'),
      update: (input) =>
        call<UserSettings>('/api/settings', { method: 'PUT', body: input }),
    },
    stats: {
      get: () => call<StatsResult>(`/api/stats`),
      snoozeBaseline: () => call<SnoozeBaseline>(`/api/snooze-baseline`),
    },
  }
}

export function MobileApiAndQuery({ children }: { children: ReactNode }) {
  const { getToken } = useAuth()
  const api = useMemo(() => createMobileApi(getToken), [getToken])
  return (
    <QueryProvider api={api}>
      <ApiProvider value={api}>
        <UndoProvider>{children}</UndoProvider>
      </ApiProvider>
    </QueryProvider>
  )
}
