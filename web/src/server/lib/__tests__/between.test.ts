import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { betweenSeconds } from '@dtn/shared/between'
import { history, taskEvents, tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import { completeTask, snoozeTask, uncompleteTask, unselect } from '../actions'
import { getSelection } from '../selection'
import { deleteTask } from '../tasks'
import { applyBetweenAction, applyTimerAction } from '../timer'

// Between Time (ADR-0009) against a real Neon Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.
// Needs migration 0021 (user_state.between_*) applied to that database.

const TEST_USER = 'user_vitest_between'

async function cleanup() {
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(taskEvents).where(eq(taskEvents.userId, TEST_USER))
  // Children first: the keeper FK is RESTRICT.
  const all = await db.select().from(tasks).where(eq(tasks.userId, TEST_USER))
  for (const t of all.filter((x) => x.timekeeperId)) {
    await db.delete(tasks).where(eq(tasks.id, t.id))
  }
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
}

async function makeTask(over: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: over.title ?? 'Between test task',
      emoji: '✅',
      // Overdue, so it always shows in the Top Tasks the flow ranks.
      due: '2026-5-12',
      timeFrame: over.timeFrame ?? 30,
      ...over,
    })
    .returning()
  return row
}

const taskRow = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

const betweenNow = async () => {
  const { between } = await getSelection(TEST_USER)
  return {
    running: between.startedAt !== null,
    seconds: betweenSeconds(between, new Date()),
  }
}

// Put `seconds` on a task's clock without waiting for them.
const bank = (id: string, seconds: number) =>
  applyTimerAction(TEST_USER, id, { kind: 'add', seconds })

describe.skipIf(!process.env.DATABASE_URL)('Between Time (integration)', () => {
  beforeEach(cleanup)
  afterAll(cleanup)

  it('Return from a running task starts Between Time; the next select takes it', async () => {
    const a = await makeTask({ title: 'A' })
    const b = await makeTask({ title: 'B' })
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await unselect(TEST_USER)
    expect((await betweenNow()).running).toBe(true)

    await applyBetweenAction(TEST_USER, { kind: 'add', seconds: 120 })
    await applyTimerAction(TEST_USER, b.id, { kind: 'start' })
    const bRow = await taskRow(b.id)
    expect(bRow.timerAccumulatedSeconds).toBeGreaterThanOrEqual(120)
    expect(await betweenNow()).toEqual({ running: false, seconds: 0 })
  })

  // Every task action keeps a clock running (ADR-0009, 2026-12-23): leaving
  // a paused task starts Between Time too. (Was: "starts nothing".)
  it('Return from a paused task starts Between Time', async () => {
    const a = await makeTask()
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await applyTimerAction(TEST_USER, a.id, { kind: 'pause' })
    await unselect(TEST_USER)
    expect((await betweenNow()).running).toBe(true)
  })

  it('paused Between Time keeps its bank and still goes to the next select', async () => {
    const a = await makeTask({ title: 'A' })
    const b = await makeTask({ title: 'B' })
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await unselect(TEST_USER)
    await applyBetweenAction(TEST_USER, { kind: 'add', seconds: 300 })
    await applyBetweenAction(TEST_USER, { kind: 'pause' })
    const paused = await betweenNow()
    expect(paused.running).toBe(false)
    expect(paused.seconds).toBeGreaterThanOrEqual(300)

    await applyTimerAction(TEST_USER, b.id, { kind: 'start' })
    expect((await taskRow(b.id)).timerAccumulatedSeconds).toBeGreaterThanOrEqual(300)
  })

  it('Clear discards Between Time', async () => {
    const a = await makeTask()
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await unselect(TEST_USER)
    await applyBetweenAction(TEST_USER, { kind: 'add', seconds: 600 })
    await applyBetweenAction(TEST_USER, { kind: 'reset' })
    expect(await betweenNow()).toEqual({ running: false, seconds: 0 })
  })

  it('resuming Between Time is refused while a task is Selected', async () => {
    const a = await makeTask()
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await applyBetweenAction(TEST_USER, { kind: 'start' })
    expect((await betweenNow()).running).toBe(false)
  })

  describe('Done flow', () => {
    it('re-picks a repeating task that still ranks first after completion', async () => {
      const daily = await makeTask({ title: 'Daily', repeat: 'Daily' })
      await applyTimerAction(TEST_USER, daily.id, { kind: 'start' })
      const res = await completeTask(TEST_USER, daily.id, 0, true, false, true)
      expect(res.flowedToId).toBe(daily.id)
      expect(await getSelection(TEST_USER)).toMatchObject({
        selectedTaskId: daily.id,
      })
      expect((await taskRow(daily.id)).timerStartedAt).not.toBeNull()
    })

    it('with nothing left to flow to, the clock carries on as Between Time', async () => {
      const once = await makeTask({ title: 'One-off' })
      await applyTimerAction(TEST_USER, once.id, { kind: 'start' })
      const res = await completeTask(TEST_USER, once.id, 0, true, false, true)
      expect(res.flowedToId).toBeNull()
      expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
      expect((await betweenNow()).running).toBe(true)
    })

    it('the pause-at-target path never starts Between Time', async () => {
      const once = await makeTask({ title: 'Fixed one-off', timeframeType: 'fixed' })
      await applyTimerAction(TEST_USER, once.id, { kind: 'start' })
      await completeTask(TEST_USER, once.id, 0, true, true)
      expect(await betweenNow()).toEqual({ running: false, seconds: 0 })
    })

    it('undo of a flowed Done re-selects the task, the flowed one paused', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      const res = await completeTask(TEST_USER, a.id, 0, true, false, true)
      expect(res.flowedToId).toBe(b.id)

      await uncompleteTask(TEST_USER, res.historyId!, 0, true)
      expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: a.id })
      expect((await taskRow(a.id)).timerStartedAt).not.toBeNull()
      expect((await taskRow(b.id)).timerStartedAt).toBeNull()
    })
  })

  describe('Snooze flow', () => {
    it('flows to the next Top Task when the clock was running', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      const res = await snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
      expect(res.flowedToId).toBe(b.id)
      expect((await taskRow(b.id)).timerStartedAt).not.toBeNull()
    })

    it('exits to the list without flowing when it was paused; Between Time starts', async () => {
      const a = await makeTask({ title: 'A' })
      await makeTask({ title: 'B' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'pause' })
      const res = await snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
      expect(res.flowedToId).toBeNull()
      expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
      expect((await betweenNow()).running).toBe(true)
    })
  })

  describe('Delete conserves time', () => {
    it("moves a running Selected Task's time into running Between Time", async () => {
      const a = await makeTask()
      await makeTask({ title: 'Untouched' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      await bank(a.id, 600)
      await deleteTask(TEST_USER, a.id)
      expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
      const b = await betweenNow()
      expect(b.running).toBe(true)
      expect(b.seconds).toBeGreaterThanOrEqual(600)
    })

    it("moves a paused Selected Task's time into Between Time, which starts", async () => {
      const a = await makeTask()
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      await bank(a.id, 300)
      await applyTimerAction(TEST_USER, a.id, { kind: 'pause' })
      await deleteTask(TEST_USER, a.id)
      const b = await betweenNow()
      expect(b.running).toBe(true)
      expect(b.seconds).toBeGreaterThanOrEqual(300)
    })

    it("a Child's time stays on its Keeper; only the clock carries on", async () => {
      const keeper = await makeTask({
        title: 'Read',
        repeat: 'Daily',
        timeframeType: 'fixed',
      })
      const child = await makeTask({
        title: 'Finish book',
        timeFrame: 0,
        timekeeperId: keeper.id,
      })
      await applyTimerAction(TEST_USER, child.id, { kind: 'start' })
      await bank(child.id, 600)
      await deleteTask(TEST_USER, child.id)
      const keeperRow = await taskRow(keeper.id)
      expect(keeperRow.timerStartedAt).toBeNull()
      expect(keeperRow.timerAccumulatedSeconds).toBeGreaterThanOrEqual(600)
      const b = await betweenNow()
      expect(b.running).toBe(true)
      expect(b.seconds).toBeLessThan(60)
    })

    it('deleting a non-selected task leaves Between Time alone', async () => {
      const a = await makeTask()
      const other = await makeTask({ title: 'Other' })
      await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
      await deleteTask(TEST_USER, other.id)
      expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: a.id })
      expect(await betweenNow()).toEqual({ running: false, seconds: 0 })
    })
  })
})
