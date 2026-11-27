import { describe, expect, it } from 'vitest'

import {
  dueTimeHasPassed,
  findNextActionableSubtask,
  isQuickWin,
  isActionableSubtask,
  isSnoozed,
  showsInTopTasks,
  sortTasks,
  willCompletingFinishTheTask,
  willSnoozingRemoveTask,
} from '../task-sorting'
import { makeTask } from './_factories'

const today = new Date(2026, 4, 15) // 2026-05-15

describe('isSnoozed', () => {
  it('returns false when no snooze', () => {
    expect(isSnoozed(makeTask())).toBe(false)
  })

  it('returns true when snooze is in the future', () => {
    const future = new Date(Date.now() + 60_000).toISOString()
    expect(isSnoozed(makeTask({ snooze: future }))).toBe(true)
  })

  it('returns false when snooze is in the past', () => {
    const past = new Date(Date.now() - 60_000).toISOString()
    expect(isSnoozed(makeTask({ snooze: past }))).toBe(false)
  })

  it('returns true when all subtasks are done', () => {
    expect(
      isSnoozed(
        makeTask({
          subtasks: [
            { title: 'a', done: true },
            { title: 'b', done: true },
          ],
        }),
      ),
    ).toBe(true)
  })
})

describe('sortTasks', () => {
  it('puts non-snoozed tasks before snoozed ones', () => {
    const future = new Date(Date.now() + 60_000).toISOString()
    const tasks = [
      makeTask({ id: 'snoozed', due: '2026-5-15', snooze: future }),
      makeTask({ id: 'active', due: '2026-5-15' }),
    ]
    sortTasks(tasks, today)
    expect(tasks.map((t) => t.id)).toEqual(['active', 'snoozed'])
  })

  it('puts due-today and past-due ahead of future-due', () => {
    const tasks = [
      makeTask({ id: 'future', due: '2026-5-20' }),
      makeTask({ id: 'today', due: '2026-5-15' }),
      makeTask({ id: 'past', due: '2026-5-10' }),
    ]
    sortTasks(tasks, today)
    // past + today are in the "due/past due" bucket and sort by date asc
    expect(tasks.map((t) => t.id)).toEqual(['past', 'today', 'future'])
  })

  it('strict deadlines among due-today rank ahead of non-strict', () => {
    const tasks = [
      makeTask({ id: 'lax', due: '2026-5-15' }),
      makeTask({ id: 'strict', due: '2026-5-15', strictDeadline: true }),
    ]
    sortTasks(tasks, today)
    expect(tasks.map((t) => t.id)).toEqual(['strict', 'lax'])
  })

  it('tie-breaks by due date then time frame (0 = last)', () => {
    const tasks = [
      makeTask({ id: 'no-time', due: '2026-5-15', timeFrame: 0 }),
      makeTask({ id: 'long', due: '2026-5-15', timeFrame: 90 }),
      makeTask({ id: 'short', due: '2026-5-15', timeFrame: 15 }),
    ]
    sortTasks(tasks, today)
    expect(tasks.map((t) => t.id)).toEqual(['short', 'long', 'no-time'])
  })

  describe('timer value', () => {
    it('a task with logged timer seconds ranks above an untouched one in the same tier', () => {
      const tasks = [
        makeTask({ id: 'untouched', due: '2026-5-15' }),
        makeTask({
          id: 'in-progress',
          due: '2026-5-15',
          timerAccumulatedSeconds: 120,
        }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['in-progress', 'untouched'])
    })

    it('counts a currently-RUNNING timer too, not just banked seconds', () => {
      const now = new Date(2026, 4, 15, 9, 5)
      const startedAt = new Date(2026, 4, 15, 9, 0)
      const tasks = [
        makeTask({ id: 'untouched', due: '2026-5-15' }),
        makeTask({
          id: 'running',
          due: '2026-5-15',
          timerStartedAt: startedAt,
          timerAccumulatedSeconds: 0,
        }),
      ]
      sortTasks(tasks, today, now)
      expect(tasks.map((t) => t.id)).toEqual(['running', 'untouched'])
    })

    it('does NOT let a not-yet-due task with logged time jump ahead of a due-today task', () => {
      const tasks = [
        makeTask({
          id: 'future-in-progress',
          due: '2026-5-20',
          timerAccumulatedSeconds: 600,
        }),
        makeTask({ id: 'due-today', due: '2026-5-15' }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual([
        'due-today',
        'future-in-progress',
      ])
    })

    it('still lets logged time break ties among not-yet-due (can-do-early) tasks', () => {
      const tasks = [
        makeTask({ id: 'future-untouched', due: '2026-5-20' }),
        makeTask({
          id: 'future-in-progress',
          due: '2026-5-20',
          timerAccumulatedSeconds: 600,
        }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual([
        'future-in-progress',
        'future-untouched',
      ])
    })

    it('a strict deadline with no timer still outranks a non-strict task with logged time', () => {
      const tasks = [
        makeTask({
          id: 'in-progress',
          due: '2026-5-15',
          timerAccumulatedSeconds: 600,
        }),
        makeTask({ id: 'strict', due: '2026-5-15', strictDeadline: true }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['strict', 'in-progress'])
    })

    it('a passed due-time with no timer still outranks a generic due-today task with logged time', () => {
      const now = new Date(2026, 4, 15, 9, 0)
      const tasks = [
        makeTask({
          id: 'in-progress',
          due: '2026-5-15',
          timerAccumulatedSeconds: 600,
        }),
        makeTask({ id: 'timed-passed', due: '2026-5-15', dueTime: '04:00' }),
      ]
      sortTasks(tasks, today, now)
      expect(tasks.map((t) => t.id)).toEqual(['timed-passed', 'in-progress'])
    })
  })

  describe('quick wins', () => {
    it('a sub-5-minute task ranks above a longer one in the same tier, even if due later', () => {
      const tasks = [
        makeTask({ id: 'long-older', due: '2026-5-10', timeFrame: 30 }),
        makeTask({ id: 'quick-newer', due: '2026-5-15', timeFrame: 3 }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['quick-newer', 'long-older'])
    })

    it('does NOT let a not-yet-due quick task jump ahead of a due-today task', () => {
      const tasks = [
        makeTask({ id: 'future-quick', due: '2026-5-20', timeFrame: 2 }),
        makeTask({ id: 'due-today', due: '2026-5-15', timeFrame: 60 }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['due-today', 'future-quick'])
    })

    it('a strict deadline still outranks a quick win', () => {
      const tasks = [
        makeTask({ id: 'quick', due: '2026-5-15', timeFrame: 2 }),
        makeTask({
          id: 'strict',
          due: '2026-5-15',
          strictDeadline: true,
          timeFrame: 60,
        }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['strict', 'quick'])
    })

    it('a task with logged timer time still outranks an untouched quick win', () => {
      const tasks = [
        makeTask({ id: 'quick', due: '2026-5-15', timeFrame: 2 }),
        makeTask({
          id: 'in-progress',
          due: '2026-5-15',
          timeFrame: 45,
          timerAccumulatedSeconds: 300,
        }),
      ]
      sortTasks(tasks, today)
      expect(tasks.map((t) => t.id)).toEqual(['in-progress', 'quick'])
    })
  })

  describe('dueTime', () => {
    // 2026-05-15 09:00 local
    const now = new Date(2026, 4, 15, 9, 0)

    it('passed dueTime ranks above plain past-due on the same date', () => {
      const tasks = [
        makeTask({ id: 'plain', due: '2026-5-15' }),
        makeTask({ id: 'timed-passed', due: '2026-5-15', dueTime: '04:00' }),
      ]
      sortTasks(tasks, today, now)
      expect(tasks.map((t) => t.id)).toEqual(['timed-passed', 'plain'])
    })

    it('future dueTime today is NOT treated as past-due', () => {
      // 7pm task at 9am — should sort BELOW a today-due task without time.
      const tasks = [
        makeTask({ id: 'plain', due: '2026-5-15' }),
        makeTask({ id: 'timed-future', due: '2026-5-15', dueTime: '19:00' }),
      ]
      sortTasks(tasks, today, now)
      expect(tasks.map((t) => t.id)).toEqual(['plain', 'timed-future'])
    })

    it('past calendar date with dueTime still counts as past-due', () => {
      const tasks = [
        makeTask({ id: 'today', due: '2026-5-15' }),
        makeTask({ id: 'yesterday-7pm', due: '2026-5-14', dueTime: '19:00' }),
      ]
      sortTasks(tasks, today, now)
      // yesterday-7pm has passed dueTime → flag #2 fires → top
      expect(tasks.map((t) => t.id)).toEqual(['yesterday-7pm', 'today'])
    })

    it('earlier passed dueTime ranks above later passed dueTime', () => {
      // both passed by 9am; 4am ranks above 6am (longer overdue).
      const tasks = [
        makeTask({ id: 'six', due: '2026-5-15', dueTime: '06:00' }),
        makeTask({ id: 'four', due: '2026-5-15', dueTime: '04:00' }),
      ]
      sortTasks(tasks, today, now)
      expect(tasks.map((t) => t.id)).toEqual(['four', 'six'])
    })
  })
})

describe('isActionableSubtask', () => {
  const now = new Date('2026-05-15T12:00:00Z')

  it('done = not actionable', () => {
    expect(isActionableSubtask({ title: 's', done: true }, now)).toBe(false)
  })

  it('not done, no snooze = actionable', () => {
    expect(isActionableSubtask({ title: 's', done: false }, now)).toBe(true)
  })

  it('not done, snooze in the past = actionable', () => {
    expect(
      isActionableSubtask(
        { title: 's', done: false, snooze: '2026-05-14T12:00:00Z' },
        now,
      ),
    ).toBe(true)
  })

  it('not done, snooze in the future = not actionable', () => {
    expect(
      isActionableSubtask(
        { title: 's', done: false, snooze: '2026-05-16T12:00:00Z' },
        now,
      ),
    ).toBe(false)
  })
})

describe('findNextActionableSubtask', () => {
  const now = new Date('2026-05-15T12:00:00Z')

  it('empty array returns undefined', () => {
    expect(findNextActionableSubtask([], now)).toBeUndefined()
  })

  it('all done returns undefined', () => {
    expect(
      findNextActionableSubtask(
        [
          { title: 'a', done: true },
          { title: 'b', done: true },
        ],
        now,
      ),
    ).toBeUndefined()
  })

  it('returns first actionable subtask', () => {
    expect(
      findNextActionableSubtask(
        [
          { title: 'a', done: true },
          { title: 'b', done: false },
          { title: 'c', done: false },
        ],
        now,
      )?.title,
    ).toBe('b')
  })

  it('skips snoozed subtasks if non-snoozed available', () => {
    expect(
      findNextActionableSubtask(
        [
          { title: 'a', done: false, snooze: '2026-05-16T12:00:00Z' },
          { title: 'b', done: false },
        ],
        now,
      )?.title,
    ).toBe('b')
  })

  it('falls back to first not-done when all not-done are snoozed', () => {
    expect(
      findNextActionableSubtask(
        [
          { title: 'a', done: true },
          { title: 'b', done: false, snooze: '2026-05-16T12:00:00Z' },
          { title: 'c', done: false, snooze: '2026-05-17T12:00:00Z' },
        ],
        now,
      )?.title,
    ).toBe('b')
  })
})

describe('willCompletingFinishTheTask', () => {
  it('true when no subtasks (one-shot task)', () => {
    expect(willCompletingFinishTheTask(makeTask({ subtasks: [] }))).toBe(true)
  })

  it('true when exactly one undone subtask left', () => {
    expect(
      willCompletingFinishTheTask(
        makeTask({
          subtasks: [
            { title: 'a', done: true },
            { title: 'b', done: false },
          ],
        }),
      ),
    ).toBe(true)
  })

  it('false when two undone subtasks remain (THE flicker-bug case)', () => {
    expect(
      willCompletingFinishTheTask(
        makeTask({
          subtasks: [
            { title: 'a', done: false },
            { title: 'b', done: false },
          ],
        }),
      ),
    ).toBe(false)
  })

  it('true when all subtasks already done (edge — completing the last one)', () => {
    expect(
      willCompletingFinishTheTask(
        makeTask({
          subtasks: [
            { title: 'a', done: true },
            { title: 'b', done: true },
          ],
        }),
      ),
    ).toBe(true)
  })
})

describe('willSnoozingRemoveTask', () => {
  it('true when allSubtasks set (whole task always snoozes)', () => {
    expect(
      willSnoozingRemoveTask(
        makeTask({
          subtasks: [{ title: 'a', done: false }],
        }),
        true,
      ),
    ).toBe(true)
  })

  it('true when no subtasks (whole task snoozes)', () => {
    expect(willSnoozingRemoveTask(makeTask({ subtasks: [] }), false)).toBe(
      true,
    )
  })

  it('false when undone subtasks exist (server only snoozes one — flicker bug)', () => {
    expect(
      willSnoozingRemoveTask(
        makeTask({
          subtasks: [
            { title: 'a', done: false },
            { title: 'b', done: false },
          ],
        }),
        false,
      ),
    ).toBe(false)
  })

  it('true when all subtasks done (server snoozes whole task)', () => {
    expect(
      willSnoozingRemoveTask(
        makeTask({
          subtasks: [
            { title: 'a', done: true },
            { title: 'b', done: true },
          ],
        }),
        false,
      ),
    ).toBe(true)
  })
})

describe('dueTimeHasPassed', () => {
  it('is false when the task has no due-time', () => {
    const t = makeTask({ due: '2026-5-1', dueTime: null })
    expect(dueTimeHasPassed(t, new Date(2026, 4, 1, 23, 0))).toBe(false)
  })

  it('is false before the due-time on the due day', () => {
    const t = makeTask({ due: '2026-5-1', dueTime: '10:00' })
    expect(dueTimeHasPassed(t, new Date(2026, 4, 1, 9, 0))).toBe(false)
  })

  it('is true once the local clock reaches the due-time', () => {
    const t = makeTask({ due: '2026-5-1', dueTime: '10:00' })
    expect(dueTimeHasPassed(t, new Date(2026, 4, 1, 10, 0))).toBe(true)
    expect(dueTimeHasPassed(t, new Date(2026, 4, 1, 12, 0))).toBe(true)
  })

  it('is true on any later day', () => {
    const t = makeTask({ due: '2026-5-1', dueTime: '10:00' })
    expect(dueTimeHasPassed(t, new Date(2026, 4, 2, 8, 0))).toBe(true)
  })
})

describe('showsInTopTasks', () => {
  const day = new Date(2026, 4, 15) // 2026-05-15

  it('always shows tasks that can be done early', () => {
    expect(showsInTopTasks(makeTask({ due: '2026-5-20' }), day)).toBe(true)
  })

  it('hides a flag-off task while its due date is ahead', () => {
    const t = makeTask({ canDoEarly: false, due: '2026-5-16' })
    expect(showsInTopTasks(t, day)).toBe(false)
  })

  it('shows a flag-off task on its due date, even with a later due-time', () => {
    const t = makeTask({ canDoEarly: false, due: '2026-5-15', dueTime: '19:00' })
    expect(showsInTopTasks(t, day)).toBe(true)
  })

  it('shows a flag-off task once it is overdue', () => {
    const t = makeTask({ canDoEarly: false, due: '2026-5-1' })
    expect(showsInTopTasks(t, day)).toBe(true)
  })

  it('treats rows without the field (stale caches) as visible', () => {
    const t = makeTask({ due: '2026-5-20' }) as Record<string, unknown>
    delete t.canDoEarly
    expect(showsInTopTasks(t as never, day)).toBe(true)
  })
})

describe('isQuickWin', () => {
  it('true under 5 minutes', () => {
    expect(isQuickWin(makeTask({ timeFrame: 1 }))).toBe(true)
    expect(isQuickWin(makeTask({ timeFrame: 4 }))).toBe(true)
  })

  it('false at exactly 5 minutes and above', () => {
    expect(isQuickWin(makeTask({ timeFrame: 5 }))).toBe(false)
    expect(isQuickWin(makeTask({ timeFrame: 30 }))).toBe(false)
  })

  it('false with no estimate (timeFrame 0)', () => {
    expect(isQuickWin(makeTask({ timeFrame: 0 }))).toBe(false)
  })
})
