import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask } from '../actions'

// A fluid task's estimate is the average of its last 14 counted sessions. Integration tests; skipped without DATABASE_URL.

const TEST_USER = 'user_vitest_fluid_estimate'
const DAY_MS = 24 * 60 * 60 * 1000

async function cleanup() {
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
  await db.delete(dailyProgress).where(eq(dailyProgress.userId, TEST_USER))
}

async function makeTask() {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: 'Workout',
      due: '2026-12-25',
      repeat: 'Daily',
      timeFrame: 100,
      timeframeType: 'fluid',
      measurementCount: 14,
      timerAccumulatedSeconds: 30 * 60,
    })
    .returning()
  return row
}

type Row = typeof tasks.$inferSelect

// A past session, `daysAgo` UTC calendar days back, at that day's midnight.
async function addSession(
  task: Row,
  daysAgo: number,
  minutes: number | null,
  over: { counts?: boolean; snapshot?: Partial<Row> } = {},
) {
  const midnight = new Date()
  midnight.setUTCHours(0, 0, 0, 0)
  await db.insert(history).values({
    userId: TEST_USER,
    taskId: task.id,
    taskSnapshot: { ...task, ...over.snapshot },
    actualSeconds: minutes === null ? null : minutes * 60,
    countsTowardEstimate: over.counts ?? true,
    completedAt: new Date(midnight.getTime() - daysAgo * DAY_MS),
  })
}

const reload = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

describe.skipIf(!process.env.DATABASE_URL)(
  'fluid estimate = 14-session average (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('averages sessions however far apart they are', async () => {
      const task = await makeTask()
      await addSession(task, 30, 10)
      await addSession(task, 400, 50)
      await completeTask(TEST_USER, task.id, 0)
      expect(await reload(task.id)).toMatchObject({
        timeFrame: 30, // (10 + 50 + 30) / 3
        measurementCount: 3,
      })
    })

    it('uses only the latest 14 sessions, this one included', async () => {
      const task = await makeTask()
      await addSession(task, 14, 500)
      for (let d = 1; d <= 13; d++) await addSession(task, d, 16)
      // A left-out session doesn't take up one of the 14 places.
      await addSession(task, 0, 500, { counts: false })
      await completeTask(TEST_USER, task.id, 0)
      expect(await reload(task.id)).toMatchObject({
        timeFrame: 17, // (13 * 16 + 30) / 14
        measurementCount: 14,
      })
    })

    it('skips uncounted, untimed, fixed, Child and other tasks’ sessions', async () => {
      const task = await makeTask()
      const other = await makeTask()
      await addSession(task, 1, 500, { counts: false })
      await addSession(task, 2, null)
      await addSession(task, 3, 500, { snapshot: { timeframeType: 'fixed' } })
      await addSession(task, 4, 0, { snapshot: { timekeeperId: other.id } })
      await addSession(other, 1, 500)
      await completeTask(TEST_USER, task.id, 0)
      expect((await reload(task.id)).timeFrame).toBe(30)
    })

    it('"don’t count" keeps the estimate and stays out of later averages', async () => {
      const task = await makeTask()
      await completeTask(TEST_USER, task.id, 0, false)
      expect((await reload(task.id)).timeFrame).toBe(100)
      await db
        .update(tasks)
        .set({ timerAccumulatedSeconds: 600 })
        .where(eq(tasks.id, task.id))
      await completeTask(TEST_USER, task.id, 0)
      expect((await reload(task.id)).timeFrame).toBe(10)
    })
  },
)
