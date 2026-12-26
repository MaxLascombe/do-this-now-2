import { describe, expect, it } from 'vitest'

import { historyDayTotals, historySpentMinutes } from '../history-time'
import { applyFullCompletion } from '../task-transitions'
import { makeTask } from './_factories'
import type { HistoryEntry, Task } from '../types'

// History's "Time spent" is the time actually tracked on the timer, never the
// planned time frame (the Daily Target credit is a separate max(planned,
// actual) — see web/src/server/lib/history-credit.ts).

const NOW = new Date('2026-12-25T20:51:00Z')

// The rows completeTaskTx would insert for a full completion of `task`.
function completeRows(task: Task): Array<HistoryEntry> {
  const result = applyFullCompletion({
    task,
    actualSeconds: task.timerAccumulatedSeconds,
    now: NOW,
  })
  return Array.from({ length: result.completions }, (_, i) => ({
    id: `h${i}`,
    userId: task.userId,
    taskId: task.id,
    taskSnapshot: result.snapshot,
    actualSeconds: result.actualSecondsPerRow,
    completedAt: NOW,
  }))
}

const TEN_H_FORTY = 10 * 3600 + 40 * 60 // 640 min tracked

describe('historySpentMinutes', () => {
  it('one-off fixed task: tracked time beyond the plan is shown in full', () => {
    const rows = completeRows(
      makeTask({
        title: 'Wrap gifts',
        timeFrame: 300,
        timerAccumulatedSeconds: TEN_H_FORTY,
        tags: ['xmas'],
      }),
    )
    expect(rows).toHaveLength(1)
    expect(historySpentMinutes(rows[0])).toBe(640)
    expect(historyDayTotals(rows)).toEqual({
      totalMinutes: 640,
      tagMinutes: [['xmas', 640]],
    })
  })

  it('one-off fluid task with (all done) subtasks: tracked time, not the estimate', () => {
    const rows = completeRows(
      makeTask({
        timeframeType: 'fluid',
        timeFrame: 300,
        measurementCount: 2,
        timerAccumulatedSeconds: TEN_H_FORTY,
        subtasks: [
          { title: 'buy', done: true },
          { title: 'wrap', done: true },
        ],
      }),
    )
    expect(historyDayTotals(rows).totalMinutes).toBe(640)
  })

  it('repeating fluid task: the row records the whole session', () => {
    const rows = completeRows(
      makeTask({
        repeat: 'Daily',
        timeframeType: 'fluid',
        timeFrame: 30,
        measurementCount: 5,
        timerAccumulatedSeconds: 95 * 60,
        subtasks: [{ title: 'a', done: true }],
      }),
    )
    expect(historyDayTotals(rows).totalMinutes).toBe(95)
  })

  it('repeating fixed task: target per caught-up row, remainder carries to the next instance', () => {
    const rows = completeRows(
      makeTask({
        repeat: 'Daily',
        timeframeType: 'fixed',
        timeFrame: 30,
        timerAccumulatedSeconds: 70 * 60,
      }),
    )
    // floor(70/30) = 2 rows of 30; 10 min carried onto tomorrow's timer.
    expect(rows).toHaveLength(2)
    expect(historyDayTotals(rows).totalMinutes).toBe(60)
  })

  it('tracked time below the plan shows the tracked time', () => {
    const rows = completeRows(
      makeTask({ timeFrame: 63, timerAccumulatedSeconds: 4 * 60 }),
    )
    expect(historySpentMinutes(rows[0])).toBe(4)
  })

  it('legacy rows without a timer value fall back to the planned time', () => {
    const legacy: HistoryEntry = {
      id: 'old',
      userId: 'u',
      taskId: null,
      taskSnapshot: makeTask({ timeFrame: 45 }),
      actualSeconds: null,
      completedAt: NOW,
    }
    expect(historySpentMinutes(legacy)).toBe(45)
  })

  it('a Child row records 0 — its time lives on the Keeper row', () => {
    const rows = completeRows(
      makeTask({ timeFrame: 0, timekeeperId: 'keeper', tags: ['read'] }),
    )
    expect(historyDayTotals(rows)).toEqual({ totalMinutes: 0, tagMinutes: [] })
  })
})
