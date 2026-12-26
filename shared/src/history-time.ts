import type { HistoryEntry } from './types'

// History's "Time spent": the time actually tracked on the task's timer,
// stored on the row as `actualSeconds` when the task was completed. It is
// never the planned time frame: a task planned at 5h and tracked for 10h
// spent 10h. (Done Minutes — the Daily Target credit — is a different
// number, max(planned, actual): see web/src/server/lib/history-credit.ts.)
//
// Legacy rows from before the timer feature have no timer value; the planned
// time frame is the only record of them, so those fall back to it.
export function historySpentMinutes(entry: HistoryEntry): number {
  if (entry.actualSeconds !== null) return Math.max(0, entry.actualSeconds) / 60
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- snapshots predate this column; may be undefined at runtime
  return entry.taskSnapshot.timeFrame ?? 0
}

export type HistoryDayTotals = {
  // Sum of every row's time spent, in (unrounded) minutes.
  totalMinutes: number
  // Minutes per tag, largest first; tags with no time are left out.
  tagMinutes: Array<[string, number]>
}

// The History page's header numbers for one day's rows.
export function historyDayTotals(
  entries: ReadonlyArray<HistoryEntry>,
): HistoryDayTotals {
  let totalMinutes = 0
  const byTag = new Map<string, number>()
  for (const e of entries) {
    const m = historySpentMinutes(e)
    totalMinutes += m
    if (m <= 0) continue
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- snapshots predate this column; may be undefined at runtime
    for (const tag of e.taskSnapshot.tags ?? []) {
      byTag.set(tag, (byTag.get(tag) ?? 0) + m)
    }
  }
  const tagMinutes = [...byTag.entries()].sort((a, b) => b[1] - a[1])
  return { totalMinutes, tagMinutes }
}
