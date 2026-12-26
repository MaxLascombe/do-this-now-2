import type { HistoryEntry } from './types'

// counted = Done Minutes credit (CONTEXT.md): ceil(max(planned, tracked)).
export type HistoryRowTime = {
  countedMinutes: number
  trackedMinutes: number | null
  plannedMinutes: number
  vsPlan: 'over' | 'under' | 'on' | 'untracked'
}

export function historyRowTime(entry: HistoryEntry): HistoryRowTime {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- snapshots predate this column; may be undefined at runtime
  const plannedMinutes = entry.taskSnapshot.timeFrame ?? 0
  if (entry.actualSeconds === null) {
    return {
      countedMinutes: Math.ceil(plannedMinutes),
      trackedMinutes: null,
      plannedMinutes,
      vsPlan: 'untracked',
    }
  }
  const trackedMinutes = Math.max(0, entry.actualSeconds) / 60
  const tracked = Math.ceil(trackedMinutes)
  const planned = Math.ceil(plannedMinutes)
  return {
    countedMinutes: Math.max(tracked, planned),
    trackedMinutes,
    plannedMinutes,
    vsPlan: tracked > planned ? 'over' : tracked < planned ? 'under' : 'on',
  }
}

// Legacy rows (pre-timer, actualSeconds null) fall back to their plan.
export function historySpentMinutes(entry: HistoryEntry): number {
  const { trackedMinutes, plannedMinutes } = historyRowTime(entry)
  return trackedMinutes ?? plannedMinutes
}

export type HistoryDayTotals = {
  trackedMinutes: number
  countedMinutes: number
}

export function historyDayTotals(
  entries: ReadonlyArray<HistoryEntry>,
): HistoryDayTotals {
  let trackedMinutes = 0
  let countedMinutes = 0
  for (const e of entries) {
    trackedMinutes += historySpentMinutes(e)
    countedMinutes += historyRowTime(e).countedMinutes
  }
  return { trackedMinutes, countedMinutes }
}
