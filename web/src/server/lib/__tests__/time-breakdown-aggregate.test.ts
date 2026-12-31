import { describe, expect, it } from 'vitest'

import { aggregateTimeBreakdown } from '../time-breakdown-aggregate'
import type { BreakdownInput, BreakdownRow } from '../time-breakdown-aggregate'

const period = {
  previousStart: new Date('2026-10-01T00:00:00Z'),
  start: new Date('2026-11-01T00:00:00Z'),
  end: new Date('2026-12-01T00:00:00Z'),
}
const NOW = new Date('2026-11-10T12:00:00Z')
const BEFORE = new Date('2026-10-10T12:00:00Z')

const row = (id: string | null, title: string, over = {}): BreakdownRow => ({
  taskId: id,
  snapshotId: id,
  title,
  emoji: '📝',
  repeat: 'Daily',
  timeFrame: 10,
  actualSeconds: 600,
  completedAt: NOW,
  ...over,
})
const live = (id: string, title: string) => ({
  id,
  title,
  emoji: '🌟',
  repeat: 'Weekly' as const,
})
const run = (input: Partial<BreakdownInput>, limit = 50) =>
  aggregateTimeBreakdown(
    { rows: [], liveTasks: [], snoozes: [], ...input },
    period,
    limit,
  )

describe('aggregateTimeBreakdown', () => {
  it('ranks by tracked minutes, with shares of the whole range past the limit', () => {
    const result = run(
      {
        rows: [
          row('a', 'Small', { actualSeconds: 600 }),
          row('b', 'Big', { actualSeconds: 3600 }),
          row('c', 'Mid', { actualSeconds: 1800 }),
        ],
      },
      2,
    )
    expect(
      result.tasks.map((t) => [
        t.title,
        t.sharePercent,
        t.cumulativeSharePercent,
      ]),
    ).toEqual([
      ['Big', 60, 60],
      ['Mid', 30, 90],
    ])
    expect(result.totals).toMatchObject({
      tasks: 3,
      completions: 3,
      trackedMinutes: 100,
      plannedMinutes: 30,
    })
    expect(result.omittedByLimit).toEqual({ tasks: 1, trackedMinutes: 10 })
  })

  it('counts near-zero completions, and falls back to the plan without a timer', () => {
    const result = run({
      rows: [
        row('a', 'A', { actualSeconds: 0 }),
        row('a', 'A', { actualSeconds: 29.9 }),
        row('a', 'A', { actualSeconds: 30 }),
        row('a', 'A', { actualSeconds: null, timeFrame: 25 }),
      ],
    })
    const expected = { nearZeroCompletions: 2, estimatedCompletions: 1 }
    expect(result.tasks[0]).toMatchObject({ ...expected, trackedMinutes: 26 })
    expect(result.totals).toMatchObject(expected)
  })

  it('keeps a renamed task together under its current title', () => {
    const { tasks } = run({
      rows: [row('a', 'Old name'), row('a', 'New name')],
      liveTasks: [live('a', 'Newest name')],
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      title: 'Newest name',
      emoji: '🌟',
      repeat: 'Weekly',
      taskId: 'a',
      completions: 2,
    })
  })

  it('keeps a renamed task together after it was deleted', () => {
    const gone = { taskId: null }
    const { tasks } = run({
      rows: [row('a', 'Old name', gone), row('a', 'New name', gone)],
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ title: 'New name', taskId: null })
  })

  it('joins a recreated task, and rows without any id, by normalized title', () => {
    const { tasks } = run({
      rows: [
        row(null, 'water  PLANTS'),
        row('old', 'Water plants ', { taskId: null }),
        row('new', 'Water plants'),
      ],
      liveTasks: [live('new', 'Water plants')],
    })
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({ taskId: 'new', completions: 3 })
  })

  it('does not merge a task with another that took over its old title', () => {
    const { tasks } = run({
      rows: [row('a', 'Gym'), row('b', 'Gym')],
      liveTasks: [live('a', 'Run'), live('b', 'Gym')],
    })
    expect(tasks.map((t) => t.taskId).sort()).toEqual(['a', 'b'])
  })

  it('attributes snoozes to existing tasks only', () => {
    const result = run({
      rows: [row('a', 'Alive'), row('x', 'Gone', { taskId: null })],
      liveTasks: [live('a', 'Alive'), live('b', 'Never done')],
      snoozes: [
        { taskId: 'a', count: 3 },
        { taskId: 'b', count: 2 },
        { taskId: null, count: 7 },
      ],
    })
    expect(
      Object.fromEntries(result.tasks.map((t) => [t.title, t.snoozes])),
    ).toEqual({ Alive: 3, Gone: null, 'Never done': 2 })
    expect(result.totals).toMatchObject({ snoozes: 12, unattributedSnoozes: 7 })
  })

  it('compares with the previous period', () => {
    const previous = { completedAt: BEFORE }
    const result = run({
      rows: [
        row('a', 'Up', { ...previous, actualSeconds: 1200 }),
        row('c', 'Dropped', previous),
        row('a', 'Up', { actualSeconds: 1800 }),
        row('b', 'New', { completedAt: period.start }),
      ],
    })
    expect(result.tasks.map((t) => t.trend)).toEqual([
      {
        previousCompletions: 1,
        previousTrackedMinutes: 20,
        changeMinutes: 10,
        changePercent: 50,
      },
      {
        previousCompletions: 0,
        previousTrackedMinutes: 0,
        changeMinutes: 10,
        changePercent: null,
      },
    ])
    expect(result.previousPeriod).toEqual({
      completions: 2,
      trackedMinutes: 30,
      estimatedCompletions: 0,
      tasksNotInRange: 1,
      trackedMinutesNotInRange: 10,
    })
  })

  it('returns zeros for an empty range', () => {
    const result = run({})
    expect(result.tasks).toEqual([])
    expect(result.totals.trackedMinutes).toBe(0)
  })
})
