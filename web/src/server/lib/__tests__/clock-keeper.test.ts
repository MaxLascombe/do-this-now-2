import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { history, taskEvents, tasks, userState } from '@dtn/shared/schema'
import { taskToInput } from '@dtn/shared/task-input'

import { db } from '../../../db'
import { serverDeps } from '../../mcp/deps'
import { completeTask, snoozeTask, unselect } from '../actions'
import { keepClock } from '../clock'
import { createTask, updateTask } from '../tasks'
import { buildLockScreenState } from '../lockscreen'
import { applyBetweenAction, applyTimerAction } from '../timer'

// The clock keeper (ADR-0009, "a clock runs while you use the app") against
// a real Postgres. Skipped without DATABASE_URL. keepClock is what the app
// calls on any interaction with no clock running, and when the open editor
// changes.

const TEST_USER = 'user_vitest_clock_keeper'
const hasDb = !!process.env.DATABASE_URL

async function cleanup() {
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(taskEvents).where(eq(taskEvents.userId, TEST_USER))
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
      title: over.title ?? 'Keeper task',
      emoji: '✅',
      due: '2026-5-12',
      timeFrame: 30,
      ...over,
    })
    .returning()
  return row
}

const taskRow = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

async function clock() {
  const state = (
    await db.select().from(userState).where(eq(userState.userId, TEST_USER))
  ).at(0)
  const running = (
    await db.select().from(tasks).where(eq(tasks.userId, TEST_USER))
  )
    .filter((t) => t.timerStartedAt)
    .map((t) => t.id)
  return {
    selectedTaskId: state?.selectedTaskId ?? null,
    lentTaskId: state?.lentTaskId ?? null,
    paused: state?.clockPausedAt != null,
    running,
    betweenStartedAt: state?.betweenStartedAt?.getTime() ?? null,
    betweenAccumulated: state?.betweenAccumulatedSeconds ?? 0,
  }
}

// Seed Between Time with a bank, running or paused.
async function seedBetween(accumulated: number, running: boolean) {
  await db
    .insert(userState)
    .values({
      userId: TEST_USER,
      betweenAccumulatedSeconds: accumulated,
      betweenStartedAt: running ? new Date() : null,
    })
    .onConflictDoUpdate({
      target: userState.userId,
      set: {
        betweenAccumulatedSeconds: accumulated,
        betweenStartedAt: running ? new Date() : null,
      },
    })
}

const keep = (editing: string | null = null) => keepClock(TEST_USER, editing)
const start = (id: string) => applyTimerAction(TEST_USER, id, { kind: 'start' })
const pause = (id: string) => applyTimerAction(TEST_USER, id, { kind: 'pause' })

describe.skipIf(!hasDb)('keepClock (clock keeper)', () => {
  beforeEach(cleanup)
  afterAll(cleanup)

  describe('any interaction', () => {
    it('first open, nothing anywhere → Between Time starts', async () => {
      await makeTask()
      await keep()
      const c = await clock()
      expect(c.betweenStartedAt).not.toBeNull()
      expect(c.running).toEqual([])
    })

    it('Between Time stopped with no Pause → resumes with its bank', async () => {
      await seedBetween(120, false)
      await keep()
      const c = await clock()
      expect(c.betweenStartedAt).not.toBeNull()
      expect(c.betweenAccumulated).toBe(120)
    })

    it('Between Time running → untouched', async () => {
      await seedBetween(5, true)
      const before = await clock()
      await keep()
      expect(await clock()).toEqual(before)
    })

    it('a stopped Selected Task with no Pause → its timer resumes, no Between Time', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      // A stop nobody chose (the bookkeeping an older client left behind).
      await db
        .update(userState)
        .set({ clockPausedAt: null })
        .where(eq(userState.userId, TEST_USER))
      await keep()
      const c = await clock()
      expect(c.running).toEqual([a.id])
      expect(c.selectedTaskId).toBe(a.id)
      expect(c.betweenStartedAt).toBeNull()
    })

    it('a task timer running → nothing changes', async () => {
      const a = await makeTask()
      await start(a.id)
      const before = await clock()
      await keep()
      expect(await clock()).toEqual(before)
    })
  })

  describe('the editor borrows the clock', () => {
    it('Between Time running → the edited task runs, taking all of it; not Selected', async () => {
      const a = await makeTask()
      await seedBetween(300, false)
      await applyBetweenAction(TEST_USER, { kind: 'start' })
      await keep(a.id)
      const c = await clock()
      expect(c.running).toEqual([a.id])
      expect(c.lentTaskId).toBe(a.id)
      expect(c.selectedTaskId).toBeNull()
      expect(c.betweenStartedAt).toBeNull()
      expect(c.betweenAccumulated).toBe(0)
      expect(
        (await taskRow(a.id)).timerAccumulatedSeconds,
      ).toBeGreaterThanOrEqual(300)
    })

    it('leaving the editor → the task pauses with its time, Between Time starts again from 0', async () => {
      const a = await makeTask()
      await seedBetween(300, true)
      await keep(a.id)
      await keep(null)
      const c = await clock()
      expect(c.lentTaskId).toBeNull()
      expect(c.running).toEqual([])
      expect(c.betweenStartedAt).not.toBeNull()
      expect(c.betweenAccumulated).toBe(0)
      expect(
        (await taskRow(a.id)).timerAccumulatedSeconds,
      ).toBeGreaterThanOrEqual(300)
    })

    it('a stopped Selected Task with no Pause, editing another → the edited one runs; on leaving the Selected one resumes', async () => {
      const sel = await makeTask({ title: 'selected' })
      const other = await makeTask({ title: 'other' })
      await start(sel.id)
      await pause(sel.id)
      await db
        .update(userState)
        .set({ clockPausedAt: null })
        .where(eq(userState.userId, TEST_USER))
      await keep(other.id)
      let c = await clock()
      expect(c.running).toEqual([other.id])
      expect(c.lentTaskId).toBe(other.id)
      expect(c.selectedTaskId).toBe(sel.id)
      await keep(null)
      c = await clock()
      expect(c.running).toEqual([sel.id])
      expect(c.lentTaskId).toBeNull()
      expect(c.betweenStartedAt).toBeNull()
    })

    it('while paused, opening another task’s editor lends nothing', async () => {
      const sel = await makeTask({ title: 'selected' })
      const other = await makeTask({ title: 'other' })
      await start(sel.id)
      await pause(sel.id)
      await keep(other.id)
      let c = await clock()
      expect(c.running).toEqual([])
      expect(c.lentTaskId).toBeNull()
      expect(c.paused).toBe(true)
      await keep(null)
      c = await clock()
      expect(c.running).toEqual([])
      expect(c.betweenStartedAt).toBeNull()
    })

    it('while paused, opening the Selected Task’s editor keeps it paused', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      await keep(a.id)
      const c = await clock()
      expect(c.running).toEqual([])
      expect(c.lentTaskId).toBeNull()
    })

    it('another task running → editing never switches it', async () => {
      const a = await makeTask({ title: 'running' })
      const b = await makeTask({ title: 'edited' })
      await start(a.id)
      const before = await clock()
      await keep(b.id)
      expect(await clock()).toEqual(before)
    })

    it('moving straight from one editor to another → the loan moves', async () => {
      const a = await makeTask({ title: 'a' })
      const b = await makeTask({ title: 'b' })
      await keep(a.id)
      await keep(b.id)
      const c = await clock()
      expect(c.running).toEqual([b.id])
      expect(c.lentTaskId).toBe(b.id)
      expect((await taskRow(a.id)).timerStartedAt).toBeNull()
    })

    it('pausing the lent task in its editor holds; leaving gives the loan back and starts nothing', async () => {
      const a = await makeTask()
      await keep(a.id)
      await pause(a.id)
      await keep(a.id)
      let c = await clock()
      expect(c.running).toEqual([])
      expect(c.lentTaskId).toBe(a.id)
      await keep(null)
      c = await clock()
      expect(c.running).toEqual([])
      expect(c.lentTaskId).toBeNull()
      expect(c.betweenStartedAt).toBeNull()
    })

    it('an explicit Start in the editor ends the loan: the task is Selected and stays running on leaving', async () => {
      const a = await makeTask()
      await keep(a.id)
      await start(a.id)
      await keep(null)
      const c = await clock()
      expect(c.selectedTaskId).toBe(a.id)
      expect(c.lentTaskId).toBeNull()
      expect(c.running).toEqual([a.id])
    })

    it('Done on the lent task → the clock goes back to Between Time', async () => {
      const a = await makeTask()
      await keep(a.id)
      await completeTask(TEST_USER, a.id, 0)
      const c = await clock()
      expect(c.lentTaskId).toBeNull()
      expect(c.running).toEqual([])
      expect(c.betweenStartedAt).not.toBeNull()
    })

    it('Snooze on the lent task → back to Between Time', async () => {
      const a = await makeTask()
      await keep(a.id)
      await snoozeTask(TEST_USER, a.id)
      const c = await clock()
      expect(c.lentTaskId).toBeNull()
      expect(c.running).toEqual([])
      expect(c.betweenStartedAt).not.toBeNull()
    })

    it('a stale editor id (deleted task) is no editor', async () => {
      await keep('00000000-0000-4000-8000-000000000000')
      const c = await clock()
      expect(c.lentTaskId).toBeNull()
      expect(c.betweenStartedAt).not.toBeNull()
    })

    it('the lock screen shows the lent task', async () => {
      const a = await makeTask({ title: 'Lent one' })
      await keep(a.id)
      const face = await buildLockScreenState(TEST_USER)
      expect(face?.taskId).toBe(a.id)
      expect(face?.running).toBe(true)
    })
  })

  describe('a Pause holds until you act', () => {
    it('pausing the Selected Task → no interaction resumes it', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      expect((await clock()).paused).toBe(true)
      await keep()
      await keep()
      const c = await clock()
      expect(c.running).toEqual([])
      expect(c.selectedTaskId).toBe(a.id)
      expect(c.betweenStartedAt).toBeNull()
    })

    it('pausing Between Time → no interaction resumes it; Resume does', async () => {
      await seedBetween(60, true)
      await applyBetweenAction(TEST_USER, { kind: 'pause' })
      await keep()
      let c = await clock()
      expect(c.betweenStartedAt).toBeNull()
      expect(c.paused).toBe(true)
      await applyBetweenAction(TEST_USER, { kind: 'start' })
      c = await clock()
      expect(c.betweenStartedAt).not.toBeNull()
      expect(c.paused).toBe(false)
    })

    it('Resume (Start) on the paused task ends the Pause', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      await start(a.id)
      const c = await clock()
      expect(c.running).toEqual([a.id])
      expect(c.paused).toBe(false)
    })

    it('a task action (an edit) resumes the Selected Task and ends the Pause', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      await updateTask(TEST_USER, a.id, {
        ...taskToInput(await taskRow(a.id)),
        title: 'renamed',
      })
      const c = await clock()
      expect(c.running).toEqual([a.id])
      expect(c.paused).toBe(false)
    })

    it('creating a task is a task action: it ends the Pause', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      await createTask(TEST_USER, {
        ...taskToInput(await taskRow(a.id)),
        title: 'new one',
      })
      const c = await clock()
      expect(c.running).toEqual([a.id])
      expect(c.paused).toBe(false)
    })

    it('Return while paused → Between Time runs, the Pause is over', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      await unselect(TEST_USER)
      const c = await clock()
      expect(c.selectedTaskId).toBeNull()
      expect(c.betweenStartedAt).not.toBeNull()
      expect(c.paused).toBe(false)
    })

    it('after the Pause ends, a later stop with no Pause is a gap the keeper fills', async () => {
      await seedBetween(0, true)
      await applyBetweenAction(TEST_USER, { kind: 'pause' })
      await applyBetweenAction(TEST_USER, { kind: 'start' })
      await applyBetweenAction(TEST_USER, { kind: 'reset' })
      await keep()
      expect((await clock()).betweenStartedAt).not.toBeNull()
    })
  })

  describe('MCP / AI tools start no clock', () => {
    it('snoozing with nothing running → no Between Time', async () => {
      const a = await makeTask()
      await serverDeps.snoozeTask(TEST_USER, a.id, false)
      const c = await clock()
      expect(c.betweenStartedAt).toBeNull()
      expect(c.running).toEqual([])
    })

    it('editing a paused Selected Task → stays paused', async () => {
      const a = await makeTask()
      await start(a.id)
      await pause(a.id)
      const row = await taskRow(a.id)
      await serverDeps.updateTask(TEST_USER, a.id, {
        ...taskToInput(row),
        title: 'renamed',
      })
      const c = await clock()
      expect(c.running).toEqual([])
      // …and the Pause still holds against the keeper.
      expect(c.paused).toBe(true)
      await keep()
      expect((await clock()).running).toEqual([])
    })

    it('completing the running Selected Task → the clock carries on as Between Time', async () => {
      const a = await makeTask()
      await start(a.id)
      await serverDeps.completeTask(TEST_USER, a.id, 0)
      const c = await clock()
      expect(c.selectedTaskId).toBeNull()
      expect(c.betweenStartedAt).not.toBeNull()
    })

    it('a running task timer elsewhere is untouched', async () => {
      const a = await makeTask({ title: 'running' })
      const b = await makeTask({ title: 'mcp target' })
      await start(a.id)
      await serverDeps.snoozeTask(TEST_USER, b.id, false)
      expect((await clock()).running).toEqual([a.id])
    })
  })
})
