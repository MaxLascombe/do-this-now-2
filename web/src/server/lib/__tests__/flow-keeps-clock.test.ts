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

// A subtask Done that leaves only snoozed subtasks snoozes the task away —
// it leaves the Now view exactly like a whole-task Snooze, so it flows the
// same way (ADR-0005/0009). The mirror case, snoozing the last actionable
// subtask while the rest are done, flows through the Snooze path.
describe.skipIf(!process.env.DATABASE_URL)(
  'a task snoozed away through its subtasks flows (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    const LATER = '2999-01-01T00:00:00.000Z'

    async function taskWithSubtasks(
      subtasks: Array<{ title: string; done: boolean; snooze?: string }>,
    ) {
      const t = await makeTask({ title: 'T', subtasks })
      await applyTimerAction(TEST_USER, t.id, { kind: 'start' }, STOP)
      return t
    }

    it('Done on the last actionable subtask (A, B snoozed) flows to the next task', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: false, snooze: LATER },
        { title: 'B', done: false, snooze: LATER },
        { title: 'C', done: false },
      ])
      const next = await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await completeTask(TEST_USER, t.id, 0, true, false, true)

      expect(result.advanced).toBe(false)
      expect(result.flowedToId).toBe(next.id)
      const after = await rowOf(t.id)
      expect(after.subtasks.map((s) => s.done)).toEqual([false, false, true])
      expect(after.timerStartedAt).toBeNull()
      // A step Done is not a snooze of the task (#466).
      expect(after.snoozeCount).toBe(0)
      expect((await rowOf(next.id)).timerStartedAt).not.toBeNull()
      const selection = await getSelection(TEST_USER)
      expect(selection.selectedTaskId).toBe(next.id)
      expect(selection.between.startedAt).toBeNull()
    })

    it('flows even when the task timer was paused, like a full Done', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: true },
        { title: 'B', done: false, snooze: LATER },
        { title: 'C', done: false },
      ])
      await applyTimerAction(TEST_USER, t.id, { kind: 'pause' }, STOP)
      const next = await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await completeTask(TEST_USER, t.id, 0, true, false, true)

      expect(result.flowedToId).toBe(next.id)
      expect((await getSelection(TEST_USER)).selectedTaskId).toBe(next.id)
    })

    it('a subtask Done that keeps the task active never flows', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: false },
        { title: 'B', done: false },
      ])
      await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await completeTask(TEST_USER, t.id, 0, true, false, true)

      expect(result.flowedToId).toBeNull()
      expect((await getSelection(TEST_USER)).selectedTaskId).toBe(t.id)
      expect((await rowOf(t.id)).timerStartedAt).not.toBeNull()
    })

    it('with nothing to flow to, the clock carries on as Between Time', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: false, snooze: LATER },
        { title: 'C', done: false },
      ])

      const result = await completeTask(TEST_USER, t.id, 0, true, false, true)

      expect(result.flowedToId).toBeNull()
      const selection = await getSelection(TEST_USER)
      expect(selection.selectedTaskId).toBeNull()
      expect(selection.between.startedAt).not.toBeNull()
    })

    it('a row Done (no flow) on the selected task leaves without flowing', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: false, snooze: LATER },
        { title: 'C', done: false },
      ])
      await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await completeTask(TEST_USER, t.id, 0)

      expect(result.flowedToId).toBeNull()
      expect((await getSelection(TEST_USER)).selectedTaskId).toBeNull()
    })

    it('mirror: snoozing the last actionable subtask (rest done) flows', async () => {
      const t = await taskWithSubtasks([
        { title: 'A', done: true },
        { title: 'B', done: true },
        { title: 'C', done: false },
      ])
      const next = await makeTask({ title: 'Next', due: '2026-5-13' })

      const result = await snoozeTask(TEST_USER, t.id, false, {
        tzOffsetMin: 0,
      })

      expect(result.scope).toBe('subtask')
      expect(result.flowedToId).toBe(next.id)
      expect((await rowOf(t.id)).snoozeCount).toBe(0)
      expect((await getSelection(TEST_USER)).selectedTaskId).toBe(next.id)
      expect((await rowOf(next.id)).timerStartedAt).not.toBeNull()
    })
  },
)
