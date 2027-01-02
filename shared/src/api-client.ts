import {
  createContext,
  createElement,
  type ReactNode,
  useContext,
} from 'react'

import type { HistoryEntry, RecapDay, StatsResult, Task } from './types'
import type { BetweenAction, BetweenState } from './between'
import type { JumpBackItem } from './jump-back'
import type { ProgressTimer } from './progress-display'
import type { TaskInput } from './task-input'
import type { Goal, GoalTime, GoalUpdate } from './goals'
import type { UserSettings } from './settings'

// Structured error thrown by both web and mobile API adapters when the
// server returns a non-2xx. `code` matches the REST envelope shape from
// web/src/server/lib/http.ts (`'unauthenticated' | 'not_found' | 'invalid'`
// | future values). Consumers can branch on `err.code` instead of parsing
// a stringified message.
export class ApiError extends Error {
  code: string
  status: number
  details?: unknown
  constructor(opts: {
    code: string
    status: number
    message?: string
    details?: unknown
  }) {
    super(opts.message ?? opts.code)
    this.name = 'ApiError'
    this.code = opts.code
    this.status = opts.status
    this.details = opts.details
  }
}

// Parse a non-2xx response body back into a typed ApiError. The server uses a
// uniform { code, message?, details? } envelope; fall back to a generic
// 'http_error' carrying the HTTP statusText when the body isn't that JSON.
export function apiErrorFromResponse(
  status: number,
  statusText: string,
  rawBody: string,
): ApiError {
  let body: { code?: string; message?: string; details?: unknown } | null = null
  try {
    body = rawBody.length > 0 ? JSON.parse(rawBody) : null
  } catch {
    // not JSON; keep body null
  }
  return new ApiError({
    code: body?.code ?? 'http_error',
    status,
    message: body?.message ?? statusText,
    details: body?.details,
  })
}

export type SnoozeBaseline = { typicalSnoozes: number | null }

export type ProgressTodayResult = {
  done: number
  lives: number
  todo: number
  streak: number
  streakIsActive: boolean
  bestStreak: number
  theoreticalMinimum: number
  daysUntilAllDone: number
  minutesToReduceTomorrowDays: number
  // Tomorrow's Daily Target from today's state, for the Morning Brief:
  // with Time Available per weekday, tomorrow can ask for more or less.
  tomorrowTodo?: number
  // The user's Workday window, echoed so every client paces with the same
  // settings the server targeted with — no separate settings fetch needed.
  workdayStartMin: number
  workdayEndMin: number
  // The horizon the Daily Target averages over — also the Counting window
  // for Once-it-counts Surface gating, so clients filter with the same
  // number the server targeted with.
  horizonDays: number
  // Timers of unfinished tasks, for the bar's faded Timed Minutes segment.
  timers: Array<ProgressTimer>
}

// `jumpBack`: Jump Back In — recently Selected tasks that can still be
// resumed and that the Top Tasks would show (isVisibleInTopTasks), newest
// first, possibly headed by the current Selected Task (the
// panel hides it; see visibleJumpBack). Optional so a cache persisted by an
// older client, or an older server, still parses.
// `between`: Between Time (ADR-0009), the clock while nothing is Selected.
// Optional for the same reason as jumpBack.
export type SelectionResult = {
  selectedTaskId: string | null
  jumpBack?: JumpBackItem[]
  between?: BetweenState
  // The task the clock is lent to while its editor is open (ADR-0009, clock
  // keeper): its timer runs without it being Selected.
  lentTaskId?: string | null
  // When the user paused the clock, until an explicit action resumes it
  // (ADR-0009): while set, the clock keeper starts nothing.
  clockPausedAt?: string | null
  // Only on an unselect that auto-completed the task it left.
  autoCompleted?: AutoCompletion
}
// historyId: the completion's history row (null on a subtask advance) — the
// global undo stack reverses a Done through it. flowedToId: the Top Task the
// server auto-flowed selection to (null when it didn't flow / list empty).
export type CompleteTaskResult = {
  advanced: boolean
  historyId: string | null
  flowedToId?: string | null
}
export type CompleteTaskOptions = {
  countMeasurement?: boolean
  // Keep a surviving repeating row selected (the pause-at-target path).
  keepSelection?: boolean
  // Explicit Done in the Focus View: the server hands selection to the next
  // Top Task, ranked after the completion lands (ADR-0009).
  flow?: boolean
}
export type SnoozeTaskOptions = {
  allSubtasks?: boolean
  // Snooze in the Focus View: flows like Done when the timer was running.
  flow?: boolean
}
export type SnoozeTaskResult = {
  scope: 'subtask' | 'task'
  flowedToId?: string | null
}
export type SnoozeManyResult = { count: number }
export type DeleteTaskResult = Record<string, never>

export type TimerAction = (
  | { kind: 'start' }
  | { kind: 'pause' }
  | { kind: 'add'; seconds: number }
  | { kind: 'reset' }
) & { at?: string /* ISO client-click time */ }

export type { JumpBackItem }

// A Pause, Return or task switch that auto-completed a fixed task past its target (see completesWhenStopped).
export type AutoCompletion = {
  taskId: string
  historyId: string
  title: string
  // The completion removed the row: a one-off, or a series that ended
  // (Repeat until). Absent from older servers.
  deleted?: boolean
}

// Mobile opts in per request so an older bundle (which completes client-side) never double-completes.
export const AUTO_COMPLETE_HEADER = 'X-Server-Auto-Complete'

export type TimerResult = Task & { autoCompleted?: AutoCompletion }

export interface ApiClient {
  tasks: {
    list(): Promise<Task[]>
    listTop(): Promise<Task[]>
    get(id: string): Promise<Task>
    create(input: TaskInput): Promise<Task>
    update(id: string, input: TaskInput): Promise<Task>
    delete(id: string): Promise<DeleteTaskResult>
    complete(id: string, opts?: CompleteTaskOptions): Promise<CompleteTaskResult>
    snooze(id: string, opts?: SnoozeTaskOptions): Promise<SnoozeTaskResult>
    // reselect: undo of a flowed Snooze — select it again, clock running.
    // undo: this reverses a snooze, so its snoozeCount goes back down too.
    unsnooze(
      id: string,
      opts?: { reselect?: boolean; undo?: boolean },
    ): Promise<Task>
    snoozeMany(ids: string[]): Promise<SnoozeManyResult>
    suggestEmojis(title: string): Promise<string[]>
    // Returns the task whose row actually holds the timer state — for
    // 0-time-frame children that's the keeper, not the task you passed.
    timer(id: string, action: TimerAction): Promise<TimerResult>
  }
  // The user's cross-device Selected Task. `get` is polled; `unselect`
  // (Return) pauses the selected task's timer and clears the pointer.
  selection: {
    get(): Promise<SelectionResult>
    unselect(): Promise<SelectionResult>
    // Between Time's own controls: pause/resume, ± adjust, Clear (reset).
    between(action: BetweenAction): Promise<BetweenState>
    // The clock keeper (ADR-0009): make sure a clock runs, given the task
    // whose editor is open on this device (null for none). The server's
    // planClock decides which clock; returns the fresh selection.
    keepClock(editingTaskId: string | null): Promise<SelectionResult>
  }
  history: {
    forDate(date: string): Promise<HistoryEntry[]>
    // Reverses a completion: restores the task from its snapshot (paused,
    // recorded time on the clock), deletes the row(s), re-finalizes progress.
    // reselect: undo of a flowed Done — the task comes back Selected,
    // clock running, pausing whatever the flow selected.
    undo(historyId: string, opts?: { reselect?: boolean }): Promise<Task>
  }
  progress: {
    today(): Promise<ProgressTodayResult>
    recap(): Promise<RecapDay[]>
  }
  goals: {
    list(): Promise<Goal[]>
    create(name: string): Promise<Goal>
    update(id: string, patch: GoalUpdate): Promise<Goal>
    // The last GOAL_TIME_DAYS days, today included.
    time(): Promise<GoalTime[]>
  }
  settings: {
    get(): Promise<UserSettings>
    update(input: UserSettings): Promise<UserSettings>
  }
  stats: {
    get(): Promise<StatsResult>
    // Median snoozes before done, for the Stuck-task nudge.
    snoozeBaseline(): Promise<SnoozeBaseline>
  }
}

const ApiContext = createContext<ApiClient | null>(null)

export function ApiProvider({
  value,
  children,
}: {
  value: ApiClient
  children: ReactNode
}) {
  return createElement(ApiContext.Provider, { value }, children)
}

export function useApi(): ApiClient {
  const api = useContext(ApiContext)
  if (!api) {
    throw new Error(
      '@dtn/shared: useApi() called outside <ApiProvider>. Wrap your app with <ApiProvider value={...}>.',
    )
  }
  return api
}
