import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { betweenSeconds } from '@dtn/shared/between'
import { history, taskEvents, tasks, userState } from '@dtn/shared/schema'
import { taskToInput } from '@dtn/shared/task-input'

import { db } from '../../../db'
import {
  completeTask,
  snoozeManyTasks,
  snoozeTask,
  uncompleteTask,
  unselect,
  unsnoozeTask,
} from '../actions'
import { deleteTask, updateTask } from '../tasks'
import { applyBetweenAction, applyTimerAction } from '../timer'

// The clock-keeps-running rule (ADR-0009 "Every task action keeps a clock
// running", settleClockTx) across every Now-page interaction, against a real
// Postgres. Skipped without DATABASE_URL. After a task action:
//   - a task Selected → its timer runs (resumed if paused), no Between Time;
//   - nothing Selected → Between Time running (a paused one resumes);
//   - Between Time already running → untouched (same start, same bank).
// Pausing (a task timer, Between Time) is never itself overridden.

const TEST_USER = 'user_vitest_clock_rule'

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
      title: over.title ?? 'Clock rule task',
      emoji: '✅',
      // Overdue, so it always shows in the Top Tasks a flow ranks.
      due: '2026-5-12',
      timeFrame: 30,
      ...over,
    })
    .returning()
  return row
}

const taskRow = async (id: string) =>
  (await db.select().from(tasks).where(eq(tasks.id, id)))[0]

// The whole clock picture: what's Selected, which task timers run, and
// Between Time as stored (start time included, to prove it wasn't restarted).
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
    running,
    betweenStartedAt: state?.betweenStartedAt?.getTime() ?? null,
    betweenAccumulated: state?.betweenAccumulatedSeconds ?? 0,
    betweenRunning: state?.betweenStartedAt != null,
  }
}

const start = (id: string) => applyTimerAction(TEST_USER, id, { kind: 'start' })
const pause = (id: string) => applyTimerAction(TEST_USER, id, { kind: 'pause' })

// Starting states ---------------------------------------------------------

// A Selected, timer paused (the user pressed Pause).
async function pausedOn(id: string) {
  await start(id)
  await pause(id)
}

// Nothing Selected, Between Time running (Return from a running task).
async function betweenRunningVia(id: string) {
  await start(id)
  await unselect(TEST_USER)
  const c = await clock()
  expect(c.betweenRunning).toBe(true)
  return c
}

// Nothing Selected, Between Time paused by the user with a bank.
async function betweenPausedVia(id: string) {
  await betweenRunningVia(id)
  await applyBetweenAction(TEST_USER, { kind: 'add', seconds: 120 })
  await applyBetweenAction(TEST_USER, { kind: 'pause' })
  const c = await clock()
  expect(c.betweenRunning).toBe(false)
  return c
}

const expectBetweenRunning = async () => {
  const c = await clock()
  expect(c.selectedTaskId).toBeNull()
  expect(c.running).toEqual([])
  expect(c.betweenRunning).toBe(true)
  return c
}

const expectUnchanged = async (before: Awaited<ReturnType<typeof clock>>) => {
  const c = await clock()
  expect(c.betweenStartedAt).toBe(before.betweenStartedAt)
  expect(c.betweenAccumulated).toBe(before.betweenAccumulated)
  return c
}

describe.skipIf(!process.env.DATABASE_URL)(
  'clock-keeps-running rule (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    describe('from idle (nothing Selected, no clock)', () => {
      it('row Snooze starts Between Time', async () => {
        const a = await makeTask()
        await snoozeTask(TEST_USER, a.id, true)
        await expectBetweenRunning()
      })

      it('row Done starts Between Time', async () => {
        const a = await makeTask()
        await makeTask({ title: 'B' })
        await completeTask(TEST_USER, a.id, 0)
        await expectBetweenRunning()
      })

      it('row Delete starts Between Time', async () => {
        const a = await makeTask()
        await deleteTask(TEST_USER, a.id)
        await expectBetweenRunning()
      })

      it('Snooze from here (snooze many) starts Between Time', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await snoozeManyTasks(TEST_USER, [a.id, b.id])
        await expectBetweenRunning()
      })

      it('Wake (unsnooze) starts Between Time', async () => {
        const a = await makeTask({
          snooze: new Date(Date.now() + 3_600_000).toISOString(),
        })
        await unsnoozeTask(TEST_USER, a.id)
        await expectBetweenRunning()
      })

      it('an edit starts Between Time', async () => {
        const a = await makeTask()
        await updateTask(TEST_USER, a.id, {
          ...taskToInput(a),
          title: 'Renamed',
        })
        await expectBetweenRunning()
      })

      it('Undo of a row Done starts Between Time', async () => {
        const a = await makeTask()
        const { historyId } = await completeTask(TEST_USER, a.id, 0)
        await applyBetweenAction(TEST_USER, { kind: 'reset' })
        await uncompleteTask(TEST_USER, historyId!, 0)
        await expectBetweenRunning()
      })
    })

    describe('leaving a paused Selected Task', () => {
      it('Return starts Between Time', async () => {
        const a = await makeTask()
        await pausedOn(a.id)
        await unselect(TEST_USER)
        await expectBetweenRunning()
      })

      it('Focus View Snooze (no flow while paused) starts Between Time', async () => {
        const a = await makeTask()
        await makeTask({ title: 'B' })
        await pausedOn(a.id)
        const res = await snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
        expect(res.flowedToId).toBeNull()
        await expectBetweenRunning()
      })

      it('Focus View Done with nothing to flow to starts Between Time', async () => {
        const a = await makeTask()
        await pausedOn(a.id)
        const res = await completeTask(TEST_USER, a.id, 0, true, false, true)
        expect(res.flowedToId).toBeNull()
        await expectBetweenRunning()
      })

      it('Delete starts Between Time, carrying the task’s banked time', async () => {
        const a = await makeTask()
        await pausedOn(a.id)
        await applyTimerAction(TEST_USER, a.id, { kind: 'add', seconds: 90 })
        await deleteTask(TEST_USER, a.id)
        const c = await expectBetweenRunning()
        expect(c.betweenAccumulated).toBeGreaterThanOrEqual(90)
      })
    })

    describe('leaving a running Selected Task (unchanged behaviour)', () => {
      it('Return carries the clock on as Between Time', async () => {
        const a = await makeTask()
        await start(a.id)
        await unselect(TEST_USER)
        await expectBetweenRunning()
      })

      it('Focus View Snooze with nothing to flow to → Between Time', async () => {
        const a = await makeTask()
        await start(a.id)
        await snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
        await expectBetweenRunning()
      })

      it('Focus View Snooze flows: the next task runs, no Between Time', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await start(a.id)
        const res = await snoozeTask(TEST_USER, a.id, true, { tzOffsetMin: 0 })
        expect(res.flowedToId).toBe(b.id)
        const c = await clock()
        expect(c.running).toEqual([b.id])
        expect(c.betweenRunning).toBe(false)
        expect(c.betweenAccumulated).toBe(0)
      })

      it('Focus View Done flows: the next task runs, no Between Time', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await start(a.id)
        const res = await completeTask(TEST_USER, a.id, 0, true, false, true)
        expect(res.flowedToId).toBe(b.id)
        const c = await clock()
        expect(c.running).toEqual([b.id])
        expect(c.betweenRunning).toBe(false)
      })
    })

    describe('a task timer running → never Between Time', () => {
      it('Done of another task leaves the running one alone', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await start(a.id)
        await completeTask(TEST_USER, b.id, 0)
        const c = await clock()
        expect(c.selectedTaskId).toBe(a.id)
        expect(c.running).toEqual([a.id])
        expect(c.betweenRunning).toBe(false)
      })

      it('Snooze / Delete / edit of another task leave it alone too', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        const c2 = await makeTask({ title: 'C' })
        const d = await makeTask({ title: 'D' })
        await start(a.id)
        await snoozeTask(TEST_USER, b.id, true)
        await deleteTask(TEST_USER, c2.id)
        await updateTask(TEST_USER, d.id, { ...taskToInput(d), title: 'D2' })
        const c = await clock()
        expect(c.running).toEqual([a.id])
        expect(c.betweenRunning).toBe(false)
      })

      it('Jump Back In / Start runs the task and takes Between Time', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await betweenRunningVia(a.id)
        await start(b.id)
        const c = await clock()
        expect(c.running).toEqual([b.id])
        expect(c.betweenRunning).toBe(false)
        expect(c.betweenAccumulated).toBe(0)
      })
    })

    describe('a Pause holds until the next task action', () => {
      it('Pause keeps the task Selected and starts nothing', async () => {
        const a = await makeTask()
        await pausedOn(a.id)
        const c = await clock()
        expect(c.selectedTaskId).toBe(a.id)
        expect(c.running).toEqual([])
        expect(c.betweenRunning).toBe(false)
      })

      it('a subtask tick on the paused Selected Task restarts its timer', async () => {
        const a = await makeTask({
          subtasks: [
            { title: 'one', done: false },
            { title: 'two', done: false },
          ],
        })
        await pausedOn(a.id)
        const row = await taskRow(a.id)
        await updateTask(TEST_USER, a.id, {
          ...taskToInput(row),
          subtasks: [
            { title: 'one', done: true },
            { title: 'two', done: false },
          ],
        })
        const c = await clock()
        expect(c.selectedTaskId).toBe(a.id)
        expect(c.running).toEqual([a.id])
        expect(c.betweenRunning).toBe(false)
      })

      it('an edit of the paused Selected Task restarts its timer, keeping its time', async () => {
        const a = await makeTask()
        await pausedOn(a.id)
        await applyTimerAction(TEST_USER, a.id, { kind: 'add', seconds: 90 })
        await updateTask(TEST_USER, a.id, { ...taskToInput(a), title: 'A2' })
        const c = await clock()
        expect(c.running).toEqual([a.id])
        expect(
          (await taskRow(a.id)).timerAccumulatedSeconds,
        ).toBeGreaterThanOrEqual(90)
      })

      it('Subtask Done on the paused Selected Task restarts its timer', async () => {
        const a = await makeTask({
          subtasks: [
            { title: 'one', done: false },
            { title: 'two', done: false },
          ],
        })
        await pausedOn(a.id)
        await completeTask(TEST_USER, a.id, 0)
        const c = await clock()
        expect(c.selectedTaskId).toBe(a.id)
        expect(c.running).toEqual([a.id])
      })

      it('an action on another task restarts the paused Selected Task', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await pausedOn(a.id)
        await snoozeTask(TEST_USER, b.id, true)
        const c = await clock()
        expect(c.selectedTaskId).toBe(a.id)
        expect(c.running).toEqual([a.id])
        expect(c.betweenRunning).toBe(false)
      })

      it("a paused Child's Keeper restarts, not the Child", async () => {
        const keeper = await makeTask({
          title: 'Read',
          repeat: 'Daily',
          timeframeType: 'fixed',
        })
        const child = await makeTask({
          title: 'Ch. 1',
          timeFrame: 0,
          timekeeperId: keeper.id,
        })
        await pausedOn(child.id)
        await updateTask(TEST_USER, child.id, {
          ...taskToInput(child),
          title: 'Ch. 1b',
        })
        const c = await clock()
        expect(c.selectedTaskId).toBe(child.id)
        expect(c.running).toEqual([keeper.id])
      })

      it('a paused Between Time resumes on the next task action, bank kept', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        const before = await betweenPausedVia(a.id)
        await snoozeTask(TEST_USER, b.id, true)
        const after = await expectBetweenRunning()
        expect(after.betweenAccumulated).toBe(before.betweenAccumulated)
      })

      it('after Clear, the next task action starts it again', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        await betweenPausedVia(a.id)
        await applyBetweenAction(TEST_USER, { kind: 'reset' })
        await snoozeTask(TEST_USER, b.id, true)
        await expectBetweenRunning()
      })
    })

    describe('Between Time already running → untouched', () => {
      it('row Snooze, Done, Delete, Wake and edit keep its start time', async () => {
        const a = await makeTask()
        const b = await makeTask({ title: 'B' })
        const c2 = await makeTask({ title: 'C' })
        const d = await makeTask({ title: 'D' })
        const e = await makeTask({
          title: 'E',
          snooze: new Date(Date.now() + 3_600_000).toISOString(),
        })
        const before = await betweenRunningVia(a.id)
        await snoozeTask(TEST_USER, b.id, true)
        await expectUnchanged(before)
        await completeTask(TEST_USER, c2.id, 0)
        await expectUnchanged(before)
        await deleteTask(TEST_USER, d.id)
        await expectUnchanged(before)
        await unsnoozeTask(TEST_USER, e.id)
        await expectUnchanged(before)
        await updateTask(TEST_USER, a.id, { ...taskToInput(a), title: 'A2' })
        await expectUnchanged(before)
        await snoozeManyTasks(TEST_USER, [a.id])
        const after = await expectUnchanged(before)
        expect(after.betweenRunning).toBe(true)
        expect(
          betweenSeconds(
            {
              betweenStartedAt: new Date(after.betweenStartedAt!),
              betweenAccumulatedSeconds: after.betweenAccumulated,
            },
            new Date(),
          ),
        ).toBeGreaterThanOrEqual(0)
      })
    })
  },
)
