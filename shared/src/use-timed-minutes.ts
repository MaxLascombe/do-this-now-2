import { useEffect, useState } from 'react'

import { timedMinutes, type ProgressTimer } from './progress-display'

const TICK_MS = 1000

// Live Timed Minutes: re-renders every second while any timer runs, idle otherwise.
export function useTimedMinutes(
  timers: ReadonlyArray<ProgressTimer> | undefined,
): number {
  const running = timers?.some((t) => t.startedAtMs !== null) ?? false
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    setNow(new Date())
    if (!running) return
    const id = setInterval(() => setNow(new Date()), TICK_MS)
    return () => clearInterval(id)
  }, [running, timers])
  return timedMinutes(timers, now)
}
