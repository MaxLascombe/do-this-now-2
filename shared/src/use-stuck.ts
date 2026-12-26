import { useSyncExternalStore } from 'react'

import { useSnoozeBaseline } from './queries'
import {
  dismissStuck,
  formatStuck,
  isStuck,
  isStuckDismissed,
  stuckDismissKey,
  subscribeStuckDismissals,
} from './stuck'
import type { Task } from './types'

export type StuckNudge = { label: string; dismiss: () => void }

// The Stuck-task nudge for one task: null unless the task is Stuck and the
// nudge wasn't dismissed for this occurrence on this device.
export function useStuckNudge(task: Task | null | undefined): StuckNudge | null {
  const typical = useSnoozeBaseline().data?.typicalSnoozes ?? null
  const key = task ? stuckDismissKey(task) : ''
  const dismissed = useSyncExternalStore(
    subscribeStuckDismissals,
    () => (key ? isStuckDismissed(key) : false),
    () => false,
  )
  if (!task || dismissed || !isStuck(task, typical)) return null
  return {
    label: formatStuck(task.snoozeCount ?? 0, typical),
    dismiss: () => dismissStuck(key),
  }
}
