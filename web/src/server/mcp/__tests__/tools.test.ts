import { afterEach, describe, expect, it, vi } from 'vitest'

import { aggregateTimeBreakdown } from '../../lib/time-breakdown-aggregate'
import { padDate } from '../tools'
import { resolveTimeZone, tzOffsetMinFor, zonedDayStart } from '../time-zone'
import { callTool, fakeDeps, makeEndpoint, makeTask } from './harness'

const ID = '11111111-1111-4111-8111-111111111111'
const MISSING = '99999999-9999-4999-8999-999999999999'

function setup(tasks = [makeTask()]) {
  const { deps, store } = fakeDeps(tasks)
  const { endpoint } = makeEndpoint(deps)
  return {
    deps,
    store,
    call: (name: string, args = {}) => callTool(endpoint, name, args),
  }
}

afterEach(() => vi.useRealTimers())

describe('read tools', () => {
  it('what_to_do_now returns the focused task and unsnoozed top tasks', async () => {
    const snoozed = makeTask({
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Later',
      snooze: new Date(Date.now() + 3600e3).toISOString(),
    })
    const { deps, call } = setup([makeTask(), snoozed])
    deps.getSelection.mockResolvedValue({ selectedTaskId: ID })
    const { data } = await call('what_to_do_now', {
      limit: 3,
      timeZone: 'Europe/Paris',
    })
    expect(data.focusedTask.title).toBe('Write report')
    expect(data.topTasks.map((t: { title: string }) => t.title)).toEqual([
      'Write report',
    ])
    expect(data.totalTopTasks).toBe(1)
    expect(deps.listTopTasks).toHaveBeenCalledWith(
      'user_mcp',
      expect.any(Number),
    )
  })

  it('what_to_do_now flags a task snoozed far more than usual as stuck', async () => {
    const { call } = setup([
      makeTask({ snoozeCount: 3 }),
      makeTask({
        id: '66666666-6666-4666-8666-666666666666',
        title: 'Call the bank',
        snoozeCount: 1,
      }),
    ])
    const { data } = await call('what_to_do_now', {})
    const byTitle = Object.fromEntries(
      data.topTasks.map((t: { title: string; stuck: boolean }) => [
        t.title,
        t.stuck,
      ]),
    )
    expect(byTitle).toEqual({ 'Write report': true, 'Call the bank': false })
    expect(data.typicalSnoozesBeforeDone).toBe(1)
  })

  it('list_tasks searches titles and subtasks case-insensitively', async () => {
    const { call } = setup([
      makeTask(),
      makeTask({
        id: '44444444-4444-4444-8444-444444444444',
        title: 'Groceries',
        due: '2026-12-1',
      }),
      makeTask({
        id: '55555555-5555-4555-8555-555555555555',
        title: 'Taxes',
        subtasks: [{ title: 'Find REPORT', done: false }],
      }),
    ])
    const byQuery = await call('list_tasks', { query: 'report' })
    expect(
      byQuery.data.tasks.map((t: { title: string }) => t.title).sort(),
    ).toEqual(['Taxes', 'Write report'])
    expect(byQuery.data.tasks[0]).not.toHaveProperty('tags')
  })

  it('list_tasks ignores the removed tag filter instead of failing', async () => {
    const { call } = setup([
      makeTask(),
      makeTask({ id: '44444444-4444-4444-8444-444444444444', title: 'B' }),
    ])
    const res = await call('list_tasks', { tag: 'home' })
    expect(res.isError).toBe(false)
    expect(res.data.tasks).toHaveLength(2)
  })

  it('get_task returns details and a readable error for an unknown id', async () => {
    const { call } = setup()
    expect((await call('get_task', { id: ID })).data.timeFrameMinutes).toBe(30)
    const missing = await call('get_task', { id: MISSING })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/No task with that id/)
  })

  it('get_task rejects a malformed id', async () => {
    const { call } = setup()
    const res = await call('get_task', { id: 'nope' })
    expect(res.isError).toBe(true)
  })

  it('get_stats and get_progress_today pass the time zone offset through', async () => {
    vi.useFakeTimers({ now: new Date('2026-07-01T12:00:00Z') })
    const { deps, call } = setup()
    const stats = await call('get_stats', { timeZone: 'America/New_York' })
    expect(stats.data.snoozesThisWeek).toBe(2)
    expect(deps.getStats).toHaveBeenCalledWith('user_mcp', 240)
    await call('get_progress_today', { timeZone: 'Asia/Tokyo' })
    expect(deps.getProgressToday).toHaveBeenCalledWith('user_mcp', -540)
  })

  it('get_history normalizes the date and summarizes entries', async () => {
    const { deps, call } = setup()
    deps.getHistory.mockResolvedValue([
      {
        id: 'h',
        userId: 'user_mcp',
        taskId: ID,
        taskSnapshot: makeTask(),
        actualSeconds: 1500,
        completedAt: new Date('2026-12-14T10:00:00Z'),
      },
    ])
    const { data } = await call('get_history', { date: '2026-12-04' })
    expect(deps.getHistory).toHaveBeenCalledWith('user_mcp', '2026-12-4', 0)
    expect(data.date).toBe('2026-12-04')
    expect(data.completed[0]).toMatchObject({
      title: 'Write report',
      minutesSpent: 25,
      plannedMinutes: 30,
    })
    expect(data.completed[0]).not.toHaveProperty('tags')
  })
})

describe('get_time_breakdown', () => {
  const periodOf = (deps: ReturnType<typeof setup>['deps']) => {
    const [, period] = deps.getTimeBreakdown.mock.calls[0]
    return [period.previousStart, period.start, period.end].map((d) =>
      d.toISOString(),
    )
  }

  it('defaults to the 90 days ending today in the user time zone', async () => {
    // Already Dec 16 in Tokyo.
    vi.useFakeTimers({ now: new Date('2026-12-15T23:30:00Z') })
    const { deps, call } = setup()
    const { data } = await call('get_time_breakdown', {
      timeZone: 'Asia/Tokyo',
    })
    expect(data).toMatchObject({
      startDate: '2026-09-18',
      endDate: '2026-12-16',
      days: 90,
      timeZone: 'Asia/Tokyo',
      notes: [],
      previousPeriod: { startDate: '2026-06-20', endDate: '2026-09-17' },
    })
    expect(periodOf(deps)).toEqual([
      '2026-06-19T15:00:00.000Z',
      '2026-09-17T15:00:00.000Z',
      '2026-12-16T15:00:00.000Z',
    ])
    expect(deps.getTimeBreakdown.mock.calls[0][2]).toBe(50)
  })

  it('uses the offset of each boundary day across a clock change', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T12:00:00Z') })
    const { deps, call } = setup()
    // New York leaves daylight time on Nov 1, 2026.
    await call('get_time_breakdown', {
      startDate: '2026-10-31',
      endDate: '2026-11-02',
      timeZone: 'America/New_York',
    })
    expect(periodOf(deps)).toEqual([
      '2026-10-28T04:00:00.000Z',
      '2026-10-31T04:00:00.000Z',
      '2026-11-03T05:00:00.000Z',
    ])
  })

  it('rejects a reversed range and days that do not exist', async () => {
    const { deps, call } = setup()
    const reversed = await call('get_time_breakdown', {
      startDate: '2026-12-02',
      endDate: '2026-12-01',
    })
    expect(reversed.isError).toBe(true)
    expect(reversed.text).toMatch(/startDate must be on or before endDate/)
    const missing = await call('get_time_breakdown', {
      startDate: '2026-02-30',
      endDate: '2026-12-01',
    })
    expect(missing.isError).toBe(true)
    expect(missing.text).toMatch(/startDate: not a real calendar day/)
    expect(deps.getTimeBreakdown).not.toHaveBeenCalled()
  })

  it('returns the rows and notes what is incomplete', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T12:00:00Z') })
    const { deps, call } = setup()
    const row = {
      taskId: ID,
      snapshotId: ID,
      title: 'Write report',
      emoji: '📝',
      repeat: 'Daily' as const,
      timeFrame: 30,
      goalId: null,
      upkeep: false,
    }
    deps.getTimeBreakdown.mockImplementation(async (_u, period, limit) =>
      aggregateTimeBreakdown(
        {
          rows: [
            {
              ...row,
              actualSeconds: null,
              completedAt: new Date('2026-04-20T12:00:00Z'),
            },
            {
              ...row,
              actualSeconds: null,
              completedAt: new Date('2026-05-10T12:00:00Z'),
            },
            {
              ...row,
              actualSeconds: 5,
              completedAt: new Date('2026-05-20T12:00:00Z'),
            },
          ],
          liveTasks: [],
          snoozes: [],
          goals: [],
        },
        period,
        limit,
      ),
    )
    const { data } = await call('get_time_breakdown', {
      startDate: '2026-05-01',
      endDate: '2026-05-31',
    })
    expect(data.tasks[0]).toMatchObject({
      title: 'Write report',
      completions: 2,
      nearZeroCompletions: 1,
      estimatedCompletions: 1,
    })
    const notes = data.notes.join('\n')
    expect(data.notes).toHaveLength(4)
    expect(notes).toMatch(/1 of 2 completions have under 30 seconds/)
    expect(notes).toMatch(/1 of 2 completions are from before time tracking/)
    expect(notes).toMatch(/previous period use planned time/)
    expect(notes).toMatch(/Snoozes were not logged before/)
  })
})

describe('zonedDayStart', () => {
  it.each([
    ['UTC', 2026, 7, 1, '2026-07-01T00:00:00.000Z'],
    ['America/New_York', 2026, 3, 8, '2026-03-08T05:00:00.000Z'],
    ['America/New_York', 2026, 3, 9, '2026-03-09T04:00:00.000Z'],
    // Midnight is skipped on these days: they start at 01:00.
    ['Africa/Cairo', 2026, 4, 24, '2026-04-23T22:00:00.000Z'],
    // Midnight happens twice: the day starts at the first one.
    ['America/Havana', 2026, 11, 1, '2026-11-01T04:00:00.000Z'],
    // Day 0 is the last day of the previous month.
    ['Asia/Kolkata', 2026, 3, 0, '2026-02-27T18:30:00.000Z'],
  ])('%s %i-%i-%i', (zone, y, m, d, iso) => {
    expect(zonedDayStart(zone, y, m, d).toISOString()).toBe(iso)
  })
})

describe('write tools', () => {
  it('create_task fills defaults and is due today in the user time zone', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-15T23:30:00Z') })
    const { deps, call } = setup()
    const res = await call('create_task', {
      title: 'Call mum',
      emoji: '📞',
      timeFrameMinutes: 10,
      timeZone: 'Asia/Tokyo',
      subtasks: [{ title: 'Find number' }],
    })
    expect(res.isError).toBe(false)
    expect(deps.createTask).toHaveBeenCalledWith(
      'user_mcp',
      expect.objectContaining({
        title: 'Call mum',
        due: '2026-12-16',
        repeat: 'No Repeat',
        timeFrame: 10,
        timekeeperId: null,
        subtasks: [{ title: 'Find number', done: false }],
        strictDeadline: true,
        surface: 'due',
        canDoEarly: false,
      }),
    )
  })

  it('create_task leaves a repeating task non-strict by default', async () => {
    const { deps, call } = setup()
    await call('create_task', {
      title: 'Stretch',
      emoji: '🧘',
      timeFrameMinutes: 10,
      repeat: 'Daily',
    })
    expect(deps.createTask).toHaveBeenCalledWith(
      'user_mcp',
      expect.objectContaining({ strictDeadline: false, surface: 'due' }),
    )
  })

  it('create_task lets the caller turn the new-task defaults off', async () => {
    const { deps, call } = setup()
    await call('create_task', {
      title: 'Read',
      emoji: '📖',
      timeFrameMinutes: 20,
      strictDeadline: false,
      waitsUntilDue: false,
    })
    expect(deps.createTask).toHaveBeenCalledWith(
      'user_mcp',
      expect.objectContaining({
        strictDeadline: false,
        surface: 'counting',
        canDoEarly: true,
      }),
    )
  })

  it('update_task keeps the stored surface unless waitsUntilDue is given', async () => {
    const { deps, call } = setup([
      makeTask({ surface: 'counting', canDoEarly: true }),
    ])
    await call('update_task', { id: ID, title: 'Renamed' })
    expect(deps.updateTask.mock.calls[0][2]).toMatchObject({
      surface: 'counting',
      canDoEarly: true,
    })
    await call('update_task', { id: ID, waitsUntilDue: true })
    expect(deps.updateTask.mock.calls[1][2]).toMatchObject({
      surface: 'due',
      canDoEarly: false,
    })
  })

  it('update_task adds skipped date ranges to the existing ones', async () => {
    const { deps, call } = setup([
      makeTask({
        repeat: 'Daily',
        repeatExceptions: [{ start: '2027-5-1', end: '2027-5-2' }],
      }),
    ])
    const res = await call('update_task', {
      id: ID,
      addRepeatExceptions: [{ start: '2027-07-01', end: '2027-07-14' }],
    })
    expect(res.isError).toBeFalsy()
    expect(deps.updateTask.mock.calls[0][2].repeatExceptions).toEqual([
      { start: '2027-5-1', end: '2027-5-2' },
      { start: '2027-7-1', end: '2027-7-14' },
    ])
    // A plain rename leaves the stored ranges as they are.
    await call('update_task', { id: ID, title: 'Renamed' })
    expect(deps.updateTask.mock.calls[1][2].repeatExceptions).toEqual([
      { start: '2027-5-1', end: '2027-5-2' },
      { start: '2027-7-1', end: '2027-7-14' },
    ])
    await call('update_task', { id: ID, repeatExceptions: [] })
    expect(deps.updateTask.mock.calls[2][2].repeatExceptions).toEqual([])
  })

  it('create_task accepts skipped date ranges', async () => {
    const { deps, call } = setup()
    await call('create_task', {
      title: 'Workout',
      emoji: '🏋️',
      timeFrameMinutes: 30,
      repeat: 'Daily',
      repeatExceptions: [{ start: '2027-07-01', end: '2027-07-14' }],
    })
    expect(deps.createTask.mock.calls[0][1].repeatExceptions).toEqual([
      { start: '2027-7-1', end: '2027-7-14' },
    ])
  })

  it('create_task reports validation errors instead of throwing', async () => {
    const { deps, call } = setup()
    const res = await call('create_task', {
      title: 'X',
      emoji: '✅',
      timeFrameMinutes: 5,
      due: '2026-02-30',
    })
    expect(res.isError).toBe(true)
    expect(res.text).toMatch(/due/)
    expect(deps.createTask).not.toHaveBeenCalled()
  })

  it('update_task changes only the given fields, including the due date', async () => {
    const { deps, call } = setup([makeTask({ dueTime: '09:00' })])
    const res = await call('update_task', {
      id: ID,
      due: '2026-12-20',
      dueTime: null,
    })
    expect(res.isError).toBe(false)
    const input = deps.updateTask.mock.calls[0][2]
    expect(input).toMatchObject({
      title: 'Write report',
      due: '2026-12-20',
      dueTime: null,
      timeFrame: 30,
    })
  })

  it('create_task and update_task ignore a tags param from older prompts', async () => {
    const { deps, call } = setup([makeTask()])
    const created = await call('create_task', {
      title: 'Tagged',
      emoji: '🏷️',
      timeFrameMinutes: 15,
      tags: ['work'],
    })
    expect(created.isError).toBe(false)
    expect(deps.createTask.mock.calls[0][1]).not.toHaveProperty('tags')
    const updated = await call('update_task', { id: ID, tags: ['work'] })
    expect(updated.isError).toBe(false)
    expect(deps.updateTask.mock.calls[0][2]).not.toHaveProperty('tags')
  })

  it('update_task keeps the done state of subtasks it already had', async () => {
    const { deps, call } = setup([
      makeTask({ subtasks: [{ title: 'Draft', done: true }] }),
    ])
    await call('update_task', {
      id: ID,
      subtasks: [{ title: 'Draft' }, { title: 'Send' }],
    })
    expect(deps.updateTask.mock.calls[0][2].subtasks).toEqual([
      { title: 'Draft', done: true, snooze: undefined },
      { title: 'Send', done: false, snooze: undefined },
    ])
  })

  it('update_task surfaces lib rule violations as tool errors', async () => {
    const { deps, call } = setup()
    deps.updateTask.mockRejectedValue(
      new Error('A task cannot be its own timekeeper'),
    )
    const res = await call('update_task', { id: ID, title: 'New' })
    expect(res).toMatchObject({
      isError: true,
      text: 'A task cannot be its own timekeeper',
    })
  })

  it('complete_task completes the task and reports no next occurrence for a one-off', async () => {
    const { deps, call } = setup()
    const { data } = await call('complete_task', { id: ID })
    expect(deps.completeTask).toHaveBeenCalledWith('user_mcp', ID, 0)
    expect(data).toEqual({
      completed: { id: ID, title: 'Write report', emoji: '📝' },
      nextOccurrence: null,
    })
  })

  it('complete_task on an unknown id is a tool error, not a crash', async () => {
    const { deps, call } = setup()
    const res = await call('complete_task', { id: MISSING })
    expect(res.isError).toBe(true)
    expect(deps.completeTask).not.toHaveBeenCalled()
  })

  it('snooze_task then unsnooze_task round-trips', async () => {
    const { deps, call } = setup()
    const snoozed = await call('snooze_task', { id: ID })
    expect(deps.snoozeTask).toHaveBeenCalledWith('user_mcp', ID, false)
    expect(snoozed.data.task.snoozed).toBe(true)
    const woken = await call('unsnooze_task', { id: ID })
    expect(woken.data.snoozed).toBe(false)
  })

  it('snooze_task maps the lib not-found error', async () => {
    const { call } = setup()
    const res = await call('snooze_task', { id: MISSING })
    expect(res.isError).toBe(true)
  })
})

describe('time zone helpers', () => {
  it('computes minutes west of UTC, DST-aware', () => {
    expect(
      tzOffsetMinFor('Europe/Paris', new Date('2026-01-15T12:00:00Z')),
    ).toBe(-60)
    expect(
      tzOffsetMinFor('Europe/Paris', new Date('2026-07-15T12:00:00Z')),
    ).toBe(-120)
    expect(
      tzOffsetMinFor('Asia/Kolkata', new Date('2026-07-15T12:00:00Z')),
    ).toBe(-330)
    expect(tzOffsetMinFor('Not/AZone')).toBe(0)
    expect(tzOffsetMinFor(undefined)).toBe(0)
  })

  it('falls back from the tool input to MCP_DEFAULT_TIME_ZONE to UTC', () => {
    expect(
      resolveTimeZone('Asia/Tokyo', { MCP_DEFAULT_TIME_ZONE: 'Europe/Paris' }),
    ).toBe('Asia/Tokyo')
    expect(
      resolveTimeZone(undefined, { MCP_DEFAULT_TIME_ZONE: 'Europe/Paris' }),
    ).toBe('Europe/Paris')
    expect(resolveTimeZone('bogus', {})).toBe('UTC')
  })

  it('padDate zero-pads stored dates', () => {
    expect(padDate('2026-1-5')).toBe('2026-01-05')
  })
})

describe('goals', () => {
  const GOAL = '44444444-4444-4444-8444-444444444444'

  it('reads a link as a goal id, upkeep or unclassified, and filters on it', async () => {
    const { call } = setup([
      makeTask({ id: ID, goalId: GOAL }),
      makeTask({ id: MISSING, upkeep: true }),
      makeTask({ id: '55555555-5555-4555-8555-555555555555' }),
    ])
    const all = await call('list_tasks')
    expect(all.data.tasks.map((t: { goal: string }) => t.goal)).toEqual([
      GOAL,
      'upkeep',
      'unclassified',
    ])
    const open = await call('list_tasks', { unclassifiedOnly: true })
    expect(open.data.total).toBe(1)
  })

  it('update_task changes the link only when asked', async () => {
    const { deps, call } = setup([makeTask({ id: ID, goalId: GOAL })])
    await call('update_task', { id: ID, title: 'Renamed' })
    expect(deps.updateTask.mock.calls[0][2]).toMatchObject({ goalId: GOAL })
    const { data } = await call('update_task', { id: ID, goal: 'upkeep' })
    expect(deps.updateTask.mock.calls[1][2]).toMatchObject({
      goalId: null,
      upkeep: true,
    })
    expect(data.goal).toBe('upkeep')
  })

  it('create_task starts unclassified unless given a goal', async () => {
    const { call } = setup()
    const args = { title: 'Read', emoji: '📖', timeFrameMinutes: 10 }
    expect((await call('create_task', args)).data.goal).toBe('unclassified')
    expect((await call('create_task', { ...args, goal: GOAL })).data.goal).toBe(
      GOAL,
    )
  })

  it('set_task_goals applies many links and reports unknown ids', async () => {
    const { deps, call } = setup()
    deps.setTaskLinks.mockResolvedValue({
      live: [ID],
      finished: [],
      notFound: [MISSING],
    })
    const { data } = await call('set_task_goals', {
      links: [
        { taskId: ID, goal: GOAL },
        { taskId: MISSING, goal: 'unclassified' },
      ],
    })
    expect(deps.setTaskLinks).toHaveBeenCalledWith('user_mcp', [
      { taskId: ID, goalId: GOAL, upkeep: false },
      { taskId: MISSING, goalId: null, upkeep: false },
    ])
    expect(data).toEqual({
      saved: 1,
      savedOnFinishedTasks: 0,
      notFound: [MISSING],
    })
  })

  it('list_goals hides archived goals unless asked', async () => {
    const { deps, call } = setup()
    deps.listGoals.mockResolvedValue([
      { id: GOAL, name: 'Goal A', archived: false },
      { id: MISSING, name: 'Goal B', archived: true },
    ])
    expect((await call('list_goals')).data.goals).toHaveLength(1)
    const all = await call('list_goals', { includeArchived: true })
    expect(all.data.goals).toHaveLength(2)
  })
})
