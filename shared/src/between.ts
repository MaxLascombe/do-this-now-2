// Between Time (ADR-0009, CONTEXT.md): the clock while nothing is Selected.
// Pure math shared by server, web and mobile so every surface shows the same
// number. Same shape as a task timer: banked seconds plus, while running,
// the time since `startedAt`.

export type BetweenState = {
  // ISO string after a JSON hop (REST, persisted cache) — coerce on read.
  startedAt: Date | string | null
  accumulatedSeconds: number
}

export const BETWEEN_LABEL = 'Between tasks'
// Lock-screen placeholder face: the Live Activity's ContentState needs a
// task id, title and emoji; Between Time has none of its own.
export const BETWEEN_LOCKSCREEN_ID = 'between'
export const BETWEEN_EMOJI = '⏳'

// The guard (like the Runaway Guard): past this, flag it and offer to clear.
export const BETWEEN_GUARD_SECONDS = 5 * 60

const toDate = (v: Date | string | null | undefined): Date | null =>
  !v ? null : v instanceof Date ? v : new Date(v)

export function betweenSeconds(
  state:
    | BetweenState
    | { betweenStartedAt: Date | null; betweenAccumulatedSeconds: number }
    | null
    | undefined,
  now: Date,
): number {
  if (!state) return 0
  const [startedAt, acc] =
    'accumulatedSeconds' in state
      ? [toDate(state.startedAt), state.accumulatedSeconds]
      : [state.betweenStartedAt, state.betweenAccumulatedSeconds]
  if (!startedAt) return Math.max(0, acc)
  return Math.max(0, acc + (now.getTime() - startedAt.getTime()) / 1000)
}

export const betweenRunning = (state: BetweenState | null | undefined) =>
  !!state?.startedAt

// Non-zero = there is something to show (running, or a paused bank).
export const betweenActive = (state: BetweenState | null | undefined) =>
  !!state && (!!state.startedAt || state.accumulatedSeconds > 0)

export const betweenGuardTripped = (
  state: BetweenState | null | undefined,
  now: Date,
) => betweenSeconds(state, now) >= BETWEEN_GUARD_SECONDS

// When the guard trips for a running clock (for scheduling a notification);
// null when paused (a paused bank never grows) or already past.
export function betweenGuardAt(
  state: BetweenState | null | undefined,
  now: Date,
): Date | null {
  const started = toDate(state?.startedAt)
  if (!state || !started) return null
  const remaining = BETWEEN_GUARD_SECONDS - betweenSeconds(state, now)
  if (remaining <= 0) return null
  return new Date(now.getTime() + remaining * 1000)
}

export type BetweenAction = (
  | { kind: 'start' }
  | { kind: 'pause' }
  | { kind: 'add'; seconds: number }
  | { kind: 'reset' }
) & { at?: string }

// Client-side mirror of the server's action math, for optimistic updates.
export function applyBetweenAction(
  state: BetweenState,
  action: BetweenAction,
  now: Date,
): BetweenState {
  const current = betweenSeconds(state, now)
  const running = !!state.startedAt
  switch (action.kind) {
    case 'start':
      return running ? state : { startedAt: now, accumulatedSeconds: current }
    case 'pause':
      return running ? { startedAt: null, accumulatedSeconds: current } : state
    case 'add':
      return {
        startedAt: running ? now : null,
        accumulatedSeconds: Math.max(0, current + action.seconds),
      }
    case 'reset':
      return { startedAt: null, accumulatedSeconds: 0 }
  }
}

export const EMPTY_BETWEEN: BetweenState = { startedAt: null, accumulatedSeconds: 0 }

