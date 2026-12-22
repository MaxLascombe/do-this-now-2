import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { dailyProgress, history, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask, snoozeTask } from '../actions'
import { getSelection } from '../selection'
import { applyTimerAction } from '../timer'

// Integration tests against a real Neon Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.
//
// A Done (or running Snooze) that flows hands the clock straight to the next
// Top Task. The completion and the flow commit together: a reader — the 3s
// poll on another tab or device — must never catch the clock stopped between
// them.

const TEST_USER = 'user_vitest_flow_keeps_clock'
const STOP = { tzOffsetMin: 0 }

async function cleanup() {
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
  await db.delete(dailyProgress).where(eq(dailyProgress.userId, TEST_USER))
}

async function makeTask(over: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: over.title ?? 'Flow test task',
      emoji: '✅',
      due: '2026-5-12',
      timeFrame: 30,
      timeframeType: 'fluid',
      ...over,
    })
    .returning()
  return row
}

const rowOf = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

// "Read" keeps the time for its Children; its own due date sits beyond the
// horizon so only the Children are Top Tasks.
async function keeperWithChildren(n: number) {
  const keeper = await makeTask({
    title: 'Read',
    due: '2999-1-1',
    timerAccumulatedSeconds: 120,
  })
  const children = []
  for (let i = 0; i < n; i++) {
    children.push(
      await makeTask({
        title: `Chapter ${i + 1}`,
        timeFrame: 0,
        timekeeperId: keeper.id,
      }),
    )
  }
  return { keeper, children }
}

// Poll `id`'s row until `work` settles; return every timerStartedAt seen.
async function pollWhile(id: string, work: Promise<unknown>) {
  const state = { settled: false }
  void work.finally(() => {
    state.settled = true
  })
  const seen: Array<Date | null> = []
  while (!state.settled) seen.push((await rowOf(id)).timerStartedAt)
  await work
  return seen
}

describe.skipIf(!process.env.DATABASE_URL)(
  'auto-flow keeps the clock running (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('Done on a Child flows to its sibling without the Keeper ever pausing', async () => {
      const {
        keeper,
        children: [a, b],
      } = await keeperWithChildren(2)
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' }, STOP)

      const done = completeTask(TEST_USER, a.id, 0, true, false, true)
      const seen = await pollWhile(keeper.id, done)

      expect((await done).flowedToId).toBe(b.id)
      expect(seen.filter((s) => s === null)).toEqual([])
      const after = await rowOf(keeper.id)
      expect(after.timerStartedAt).not.toBeNull()
      expect(after.timerAccumulatedSeconds).toBeGreaterThanOrEqual(120)
      const selection = await getSelection(TEST_USER)
      expect(selection.selectedTaskId).toBe(b.id)
      expect(selection.between.startedAt).toBeNull()
    })

    it('Done on a task flows to the next one already running', async () => {
      const first = await makeTask({ title: 'First' })
      await applyTimerAction(TEST_USER, first.id, { kind: 'start' }, STOP)
      const next = await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await completeTask(
        TEST_USER,
        first.id,
        0,
        true,
        false,
        true,
      )

      expect(result.flowedToId).toBe(next.id)
      expect((await rowOf(next.id)).timerStartedAt).not.toBeNull()
      expect((await getSelection(TEST_USER)).between.startedAt).toBeNull()
    })

    it('a running Snooze flows to the next task in the same commit', async () => {
      const {
        keeper,
        children: [a, b],
      } = await keeperWithChildren(2)
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' }, STOP)

      const snooze = snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
      const seen = await pollWhile(keeper.id, snooze)

      expect((await snooze).flowedToId).toBe(b.id)
      expect(seen.filter((s) => s === null)).toEqual([])
    })

    it('Done with nothing left to flow to stops the task timer (Between Time runs)', async () => {
      const {
        keeper,
        children: [a],
      } = await keeperWithChildren(1)
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' }, STOP)

      const result = await completeTask(TEST_USER, a.id, 0, true, false, true)

      expect(result.flowedToId).toBeNull()
      expect((await rowOf(keeper.id)).timerStartedAt).toBeNull()
      const selection = await getSelection(TEST_USER)
      expect(selection.selectedTaskId).toBeNull()
      expect(selection.between.startedAt).not.toBeNull()
    })

    it('a row Done (no flow) leaves the selection and its timer alone', async () => {
      const running = await makeTask({ title: 'Running' })
      await applyTimerAction(TEST_USER, running.id, { kind: 'start' }, STOP)
      const other = await makeTask({ title: 'Other' })

      const result = await completeTask(TEST_USER, other.id, 0)

      expect(result.flowedToId).toBeNull()
      expect((await rowOf(running.id)).timerStartedAt).not.toBeNull()
      expect((await getSelection(TEST_USER)).selectedTaskId).toBe(running.id)
    })
  },
)
