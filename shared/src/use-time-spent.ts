import { useEffect, useState } from 'react'

import {
  msUntilTimeSpentChange,
  taskTimeSpentLabel,
  type TimerFields,
} from './timer-utils'

// The small-card "1h05 spent" chip, kept live: a paused task's label is
// static (no timer at all); a running one re-renders only when the coarse
// label actually changes — once a minute — via a timeout aimed at the next
// minute boundary, so a whole list costs one timeout for the one running
// task (CONTEXT.md: at most one timer runs).
export function useTimeSpentLabel(task: TimerFields): string {
  const { timerStartedAt, timerAccumulatedSeconds } = task
  // Rehydrated caches hold an ISO string; key on the instant either way.
  const startedKey = timerStartedAt ? new Date(timerStartedAt).getTime() : null
  const [tick, bump] = useState(0)
  useEffect(() => {
    const delay = msUntilTimeSpentChange(
      {
        timerStartedAt: startedKey == null ? null : new Date(startedKey),
        timerAccumulatedSeconds,
      },
      new Date(),
    )
    if (delay == null) return
    // +50ms so the tick lands just past the boundary, not a hair before it.
    const id = setTimeout(() => bump((n) => n + 1), delay + 50)
    return () => clearTimeout(id)
  }, [startedKey, timerAccumulatedSeconds, tick])
  // Always computed against the wall clock, so a re-render for any other
  // reason (task update, parent tick) never shows a stale value.
  return taskTimeSpentLabel(task, new Date())
}
