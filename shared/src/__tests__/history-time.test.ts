import { describe, expect, it } from 'vitest'

import {
  historyDayTotals,
  historyRowTime,
  historySpentMinutes,
} from '../history-time'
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
      trackedMinutes: 640,
      countedMinutes: 640,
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
    expect(historyDayTotals(rows).trackedMinutes).toBe(640)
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
    expect(historyDayTotals(rows).trackedMinutes).toBe(95)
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
    expect(historyDayTotals(rows).trackedMinutes).toBe(60)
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
    expect(historyDayTotals(rows)).toEqual({
      trackedMinutes: 0,
      countedMinutes: 0,
      tagMinutes: [],
    })
  })
})

// The History row's right column (design C1): the big number is what counted
// toward the progress bar — max(planned, tracked), the Done Minutes credit —
// and the small line says why it differs from what was tracked.
const row = (
  timeFrame: number,
  actualSeconds: number | null,
): HistoryEntry => ({
  id: 'r',
  userId: 'u',
  taskId: null,
  taskSnapshot: makeTask({ timeFrame, tags: ['t'] }),
  actualSeconds,
  completedAt: NOW,
})

describe('historyRowTime', () => {
  it('over plan: counts the tracked time', () => {
    expect(historyRowTime(row(300, 744 * 60))).toEqual({
      countedMinutes: 744,
      trackedMinutes: 744,
      plannedMinutes: 300,
      vsPlan: 'over',
    })
  })

  it('under plan: counts the plan, keeps what it only took', () => {
    expect(historyRowTime(row(63, 4 * 60))).toEqual({
      countedMinutes: 63,
      trackedMinutes: 4,
      plannedMinutes: 63,
      vsPlan: 'under',
    })
  })

  it('on plan when both round to the same minute', () => {
    expect(historyRowTime(row(13, 12.6 * 60)).vsPlan).toBe('on')
    expect(historyRowTime(row(13, 13 * 60)).countedMinutes).toBe(13)
  })

  it('counted matches the progress-bar credit: ceil of the larger', () => {
    expect(historyRowTime(row(29.4, 10 * 60)).countedMinutes).toBe(30)
    expect(historyRowTime(row(10, 30.2 * 60)).countedMinutes).toBe(31)
  })

  it('legacy row without a timer value: counts the plan, nothing tracked', () => {
    expect(historyRowTime(row(45, null))).toEqual({
      countedMinutes: 45,
      trackedMinutes: null,
      plannedMinutes: 45,
      vsPlan: 'untracked',
    })
  })
})

describe('historyDayTotals counted vs tracked', () => {
  it('the Dec 25 day: 12h40 tracked, 15h05 counted, tags by counted time', () => {
    const day = [
      row(13, 4 * 60),
      row(1, 0),
      row(63, 4 * 60),
      row(300, 744 * 60),
      row(36, 6 * 60),
      row(30, 2 * 60),
      row(18, 0),
    ]
    const totals = historyDayTotals(day)
    expect(totals.trackedMinutes).toBe(760)
    expect(totals.countedMinutes).toBe(905)
    expect(totals.tagMinutes).toEqual([['t', 905]])
  })
})
