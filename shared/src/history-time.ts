import type { HistoryEntry } from './types'

// A History row's time, three ways:
// - tracked: the timer value stored on the row at completion (actualSeconds).
//   Legacy rows from before the timer feature have none.
// - planned: the task's time frame when it was completed.
// - counted: what the row credited toward the progress bar (Done Minutes in
//   CONTEXT.md) — the larger of the two, rounded up to a whole minute so the
//   day's sum matches the bar.
// History shows counted as the main number (design C1), plus a line saying
// why it differs from tracked: "of 5h planned" over plan, "only took 0h04"
// under plan.
export type HistoryRowTime = {
  countedMinutes: number
  trackedMinutes: number | null
  plannedMinutes: number
  // 'untracked': a legacy row with no timer value.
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

// The time actually tracked on a row, in minutes. Legacy rows fall back to
// the planned time frame, the only record of them.
export function historySpentMinutes(entry: HistoryEntry): number {
  const { trackedMinutes, plannedMinutes } = historyRowTime(entry)
  return trackedMinutes ?? plannedMinutes
}

export type HistoryDayTotals = {
  // Sum of the time actually tracked (legacy rows: their plan), unrounded.
  trackedMinutes: number
  // Sum of what counted toward the progress bar, in whole minutes.
  countedMinutes: number
  // Counted minutes per tag, largest first; tags with no time are left out.
  tagMinutes: Array<[string, number]>
}

// The History page's header numbers for one day's rows.
export function historyDayTotals(
  entries: ReadonlyArray<HistoryEntry>,
): HistoryDayTotals {
  let trackedMinutes = 0
  let countedMinutes = 0
  const byTag = new Map<string, number>()
  for (const e of entries) {
    trackedMinutes += historySpentMinutes(e)
    const m = historyRowTime(e).countedMinutes
    countedMinutes += m
    if (m <= 0) continue
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- snapshots predate this column; may be undefined at runtime
    for (const tag of e.taskSnapshot.tags ?? []) {
      byTag.set(tag, (byTag.get(tag) ?? 0) + m)
    }
  }
  const tagMinutes = [...byTag.entries()].sort((a, b) => b[1] - a[1])
  return { trackedMinutes, countedMinutes, tagMinutes }
}
