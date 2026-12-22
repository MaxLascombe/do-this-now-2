import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dateString, getUserToday } from '@dtn/shared/helpers'
import {
  dailyProgress,
  history,
  taskEvents,
  tasks,
  userState,
} from '@dtn/shared/schema'
import { taskToInput } from '@dtn/shared/task-input'

import { db } from '../../../db'
import { completeTask, uncompleteTask } from '../actions'
import { createTask, updateTask } from '../tasks'
import { applyTimerAction } from '../timer'

// Repeat until (CONTEXT.md) against a real Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.

const TEST_USER = 'user_vitest_repeat_until'
const TZ = 0

async function cleanup() {
  await db.delete(taskEvents).where(eq(taskEvents.userId, TEST_USER))
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
  await db.delete(dailyProgress).where(eq(dailyProgress.userId, TEST_USER))
}

// The user's calendar day (tz 0) shifted by `delta` days, as YYYY-M-D.
const day = (delta: number) => {
  const d = new Date(getUserToday(TZ).todayDate)
  d.setDate(d.getDate() + delta)
  return dateString(d)
}

async function makeTask(over: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: 'Repeat-until task',
      emoji: '🔁',
      due: day(0),
      repeat: 'Daily',
      timeFrame: 30,
      timeframeType: 'fluid',
      ...over,
    })
    .returning()
  return row
}

const rowOf = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id))).at(0)
const historyFor = (taskId: string) =>
  db.select().from(history).where(eq(history.taskId, taskId))

describe.skipIf(!process.env.DATABASE_URL)('Repeat until (integration)', () => {
  beforeEach(cleanup)
  afterAll(cleanup)

  it('completing before the until date reschedules as usual', async () => {
    const t = await makeTask({ repeatUntil: day(1) })
    await completeTask(TEST_USER, t.id, TZ)
    const after = await rowOf(t.id)
    expect(after?.due).toBe(day(1))
    expect(after?.repeatUntil).toBe(day(1))
    expect(await historyFor(t.id)).toHaveLength(1)
  })

  it('completing the last occurrence deletes the task and logs history', async () => {
    const t = await makeTask({ repeatUntil: day(0) })
    const result = await completeTask(TEST_USER, t.id, TZ)
    expect(result.advanced).toBe(true)
    expect(await rowOf(t.id)).toBeUndefined()
    const rows = await db
      .select()
      .from(history)
      .where(eq(history.userId, TEST_USER))
    expect(rows).toHaveLength(1)
    expect(rows[0].taskSnapshot.repeatUntil).toBe(day(0))
  })

  it('undo of the last occurrence restores the task with its until date', async () => {
    const t = await makeTask({ repeatUntil: day(0) })
    const { historyId } = await completeTask(TEST_USER, t.id, TZ)
    const restored = await uncompleteTask(TEST_USER, historyId!, TZ)
    expect(restored.due).toBe(day(0))
    expect(restored.repeatUntil).toBe(day(0))
  })

  it('rolling: an overdue task past its until date ends on completion', async () => {
    // Due 3 days ago, until yesterday: next would be tomorrow (from today).
    const t = await makeTask({
      due: day(-3),
      rolling: true,
      repeatUntil: day(-1),
    })
    await completeTask(TEST_USER, t.id, TZ)
    expect(await rowOf(t.id)).toBeUndefined()
  })

  it('fixed timer auto-complete (pause at target) ends the series via catch-up', async () => {
    // Due 2 days ago, until today: 3 occurrences left. 4.5 targets banked
    // → only 3 rows, the whole session credited, the row deleted.
    const t = await makeTask({
      due: day(-2),
      timeframeType: 'fixed',
      repeatUntil: day(0),
      timerAccumulatedSeconds: 4.5 * 30 * 60,
    })
    await applyTimerAction(
      TEST_USER,
      t.id,
      { kind: 'start' },
      { tzOffsetMin: TZ },
    )
    const result = await applyTimerAction(
      TEST_USER,
      t.id,
      { kind: 'pause' },
      { tzOffsetMin: TZ },
    )
    expect(result.autoCompleted).toMatchObject({ taskId: t.id, deleted: true })
    expect(await rowOf(t.id)).toBeUndefined()
    const rows = await historyFor(t.id)
    // FK SET NULL on delete: look the rows up by user instead.
    expect(rows).toHaveLength(0)
    const all = await db
      .select()
      .from(history)
      .where(eq(history.userId, TEST_USER))
    expect(all).toHaveLength(3)
    const credited = all.reduce((s, r) => s + (r.actualSeconds ?? 0), 0)
    expect(credited).toBeGreaterThanOrEqual(4.5 * 30 * 60)
  })

  it('fixed timer auto-complete inside the series keeps the row', async () => {
    const t = await makeTask({
      timeframeType: 'fixed',
      repeatUntil: day(5),
      timerAccumulatedSeconds: 31 * 60,
    })
    await applyTimerAction(
      TEST_USER,
      t.id,
      { kind: 'start' },
      { tzOffsetMin: TZ },
    )
    const result = await applyTimerAction(
      TEST_USER,
      t.id,
      { kind: 'pause' },
      { tzOffsetMin: TZ },
    )
    expect(result.autoCompleted).toMatchObject({ taskId: t.id, deleted: false })
    expect((await rowOf(t.id))?.due).toBe(day(1))
  })

  it('create stores it; "No Repeat" clears it', async () => {
    const created = await createTask(TEST_USER, {
      ...taskToInput({
        ...(await makeTask()),
        repeatUntil: day(7),
      }),
    })
    expect(created.repeatUntil).toBe(day(7))
    const updated = await updateTask(TEST_USER, created.id, {
      ...taskToInput(created),
      repeat: 'No Repeat',
    })
    expect(updated?.repeatUntil).toBeNull()
  })

  it('an update from a client that predates the field keeps the stored value', async () => {
    const t = await makeTask({ repeatUntil: day(7) })
    const { repeatUntil: _r, ...legacy } = taskToInput(t)
    const updated = await updateTask(TEST_USER, t.id, {
      ...legacy,
      title: 'Renamed',
    })
    expect(updated?.title).toBe('Renamed')
    expect(updated?.repeatUntil).toBe(day(7))
  })

  it('…but drops it when that update moved the due date past it', async () => {
    const t = await makeTask({ repeatUntil: day(2) })
    const { repeatUntil: _r, ...legacy } = taskToInput(t)
    const updated = await updateTask(TEST_USER, t.id, {
      ...legacy,
      due: day(3),
    })
    expect(updated?.repeatUntil).toBeNull()
  })

  it('explicit null clears it', async () => {
    const t = await makeTask({ repeatUntil: day(7) })
    const updated = await updateTask(TEST_USER, t.id, {
      ...taskToInput(t),
      repeatUntil: null,
    })
    expect(updated?.repeatUntil).toBeNull()
  })
})
