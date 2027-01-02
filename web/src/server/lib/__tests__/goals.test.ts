import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import {
  dailyProgress,
  goals,
  history,
  taskEvents,
  tasks,
  userState,
} from '@dtn/shared/schema'
import { taskToInput } from '@dtn/shared/task-input'

import { db } from '../../../db'
import { completeTask, uncompleteTask } from '../actions'
import {
  GoalNameTakenError,
  GoalNotFoundError,
  createGoal,
  listGoals,
  setTaskLinks,
  updateGoal,
} from '../goals'
import { createTask, deleteTask, getTask, updateTask } from '../tasks'
import { getGoalTime, getTimeBreakdown } from '../time-breakdown'

// Integration tests; skipped without DATABASE_URL.

const TEST_USER = 'user_vitest_goals'
const OTHER_USER = 'user_vitest_goals_other'
const MISSING = '00000000-0000-4000-8000-000000000000'

async function cleanup() {
  for (const user of [TEST_USER, OTHER_USER]) {
    for (const table of [
      taskEvents,
      history,
      userState,
      tasks,
      dailyProgress,
      goals,
    ])
      await db.delete(table).where(eq(table.userId, user))
  }
}

const make = (over: Partial<Parameters<typeof createTask>[1]> = {}) =>
  createTask(TEST_USER, {
    title: 'Sample',
    emoji: '📝',
    due: '2026-5-12',
    dueTime: null,
    strictDeadline: false,
    canDoEarly: true,
    repeat: 'Daily',
    repeatInterval: 1,
    repeatUnit: 'day',
    repeatWeekdays: [false, false, false, false, false, false, false],
    timeFrame: 10,
    timekeeperId: null,
    timeframeType: 'fluid',
    rolling: false,
    repeatExceptions: [],
    subtasks: [],
    ...over,
  })

const link = async (id: string) => {
  const t = await getTask(TEST_USER, id)
  return t && { goalId: t.goalId, upkeep: t.upkeep }
}

const breakdown = () =>
  getTimeBreakdown(
    TEST_USER,
    {
      previousStart: new Date(Date.now() - 2 * 86400e3),
      start: new Date(Date.now() - 86400e3),
      end: new Date(Date.now() + 86400e3),
    },
    50,
  )

describe.skipIf(!process.env.DATABASE_URL)('goals (integration)', () => {
  beforeEach(cleanup)
  afterAll(cleanup)

  it('creates, renames, archives and restores, refusing a taken name', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    await expect(createGoal(TEST_USER, 'goal a')).rejects.toThrow(
      GoalNameTakenError,
    )
    await updateGoal(TEST_USER, a.id, { archived: true })
    await expect(createGoal(TEST_USER, 'Goal A')).rejects.toThrow(/Restore/)
    expect(await updateGoal(TEST_USER, a.id, { name: 'GOAL A' })).toEqual({
      id: a.id,
      name: 'GOAL A',
      archived: true,
    })
    await updateGoal(TEST_USER, a.id, { archived: false })
    expect(await listGoals(TEST_USER)).toEqual([
      { id: a.id, name: 'GOAL A', archived: false },
    ])
    await expect(
      updateGoal(OTHER_USER, a.id, { name: 'Mine' }),
    ).rejects.toThrow(GoalNotFoundError)
  })

  it('an edit from a client without goals keeps the link', async () => {
    const goal = await createGoal(TEST_USER, 'Goal A')
    const task = await make({ goalId: goal.id })
    const { goalId, upkeep, ...old } = taskToInput(task)
    await updateTask(TEST_USER, task.id, { ...old, title: 'Renamed' })
    expect(await link(task.id)).toEqual({ goalId: goal.id, upkeep: false })
    await updateTask(TEST_USER, task.id, { ...old, upkeep: true })
    expect(await link(task.id)).toEqual({ goalId: null, upkeep: true })
  })

  it("refuses another user's goal, but keeps an archived one", async () => {
    const theirs = await createGoal(OTHER_USER, 'Theirs')
    await expect(make({ goalId: theirs.id })).rejects.toThrow('Goal not found')
    const mine = await createGoal(TEST_USER, 'Goal A')
    const task = await make({ goalId: mine.id })
    await updateGoal(TEST_USER, mine.id, { archived: true })
    await updateTask(TEST_USER, task.id, taskToInput(task))
    expect(await link(task.id)).toEqual({ goalId: mine.id, upkeep: false })
  })

  it('a repeating task keeps its goal when done, and undo keeps a newer one', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    const b = await createGoal(TEST_USER, 'Goal B')
    const task = await make({ goalId: a.id })
    const { historyId } = await completeTask(TEST_USER, task.id, 0)
    expect(await link(task.id)).toEqual({ goalId: a.id, upkeep: false })
    await setTaskLinks(TEST_USER, [
      { taskId: task.id, goalId: b.id, upkeep: false },
    ])
    await uncompleteTask(TEST_USER, historyId!, 0)
    expect(await link(task.id)).toEqual({ goalId: b.id, upkeep: false })
  })

  it('undo of a finished one-off brings its goal back', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    const task = await make({ goalId: a.id, repeat: 'No Repeat' })
    const { historyId } = await completeTask(TEST_USER, task.id, 0)
    expect(await getTask(TEST_USER, task.id)).toBeNull()
    const restored = await uncompleteTask(TEST_USER, historyId!, 0)
    expect(restored).toMatchObject({ goalId: a.id, upkeep: false })
  })

  it('links live and finished tasks in one call, same titles together', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    const live = await make({ title: 'Live' })
    const done: Array<string> = []
    for (const title of ['Errand', 'errand ', 'Other']) {
      const t = await make({ title, repeat: 'No Repeat' })
      await completeTask(TEST_USER, t.id, 0)
      done.push(t.id)
    }
    const result = await setTaskLinks(TEST_USER, [
      { taskId: live.id, goalId: null, upkeep: true },
      { taskId: done[1], goalId: a.id, upkeep: false },
      { taskId: MISSING, goalId: a.id, upkeep: false },
    ])
    expect(result).toEqual({
      live: [live.id],
      finished: [done[1]],
      notFound: [MISSING],
    })
    expect(await link(live.id)).toEqual({ goalId: null, upkeep: true })

    const { goals: byGoal, tasks: rows } = await breakdown()
    expect(byGoal.map((g) => [g.goal, g.completions]).sort()).toEqual(
      [
        [a.id, 2],
        ['upkeep', 0],
        ['unclassified', 1],
      ].sort(),
    )
    expect(rows.find((r) => r.finishedTaskId === done[2])?.goal).toBe(
      'unclassified',
    )
  })

  it('saves nothing when one goal is unknown', async () => {
    const task = await make()
    await expect(
      setTaskLinks(TEST_USER, [
        { taskId: task.id, goalId: null, upkeep: true },
        { taskId: task.id, goalId: MISSING, upkeep: false },
      ]),
    ).rejects.toThrow('Goal not found')
    expect(await link(task.id)).toEqual({ goalId: null, upkeep: false })
  })

  it('a deleted task keeps the goal of its past time', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    const task = await make({ goalId: a.id })
    await completeTask(TEST_USER, task.id, 0)
    await deleteTask(TEST_USER, task.id)
    const { goals: byGoal } = await breakdown()
    expect(byGoal.find((g) => g.goal === a.id)?.completions).toBe(1)
  })

  it('the Goals page counts the last 90 local days, today included', async () => {
    const a = await createGoal(TEST_USER, 'Goal A')
    const task = await make({ goalId: a.id })
    // 23:30 on 1 June in UTC-4, already 2 June in UTC.
    const now = new Date('2026-06-02T03:30:00Z')
    await db.insert(history).values(
      // First minute of the window, last minute before it, and today.
      [
        '2026-03-04T04:00:00Z',
        '2026-03-04T03:59:00Z',
        '2026-06-02T03:00:00Z',
      ].map((at) => ({
        userId: TEST_USER,
        taskId: task.id,
        completedAt: new Date(at),
        actualSeconds: 600,
        taskSnapshot: task,
      })),
    )
    const time = await getGoalTime(TEST_USER, 240, now)
    expect(time.find((t) => t.goal === a.id)).toEqual({
      goal: a.id,
      trackedMinutes: 20,
      sharePercent: 100,
    })
  })
})
