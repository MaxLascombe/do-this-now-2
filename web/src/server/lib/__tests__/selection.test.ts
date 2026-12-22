import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { tasks, userState } from '@dtn/shared/schema'

import { db } from '../../../db'
import {
  completeTask,
  snoozeManyTasks,
  snoozeTask,
  unselect,
} from '../actions'
import { getSelection } from '../selection'
import { applyTimerAction } from '../timer'

// Integration tests against a real Neon Postgres. Skipped in CI (no
// DATABASE_URL). Namespaced to a dedicated test user, cleaned up each run.

const TEST_USER = 'user_vitest_selection'

async function cleanup() {
  await db.delete(userState).where(eq(userState.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
}

async function makeTask(over: Partial<typeof tasks.$inferInsert> = {}) {
  const [row] = await db
    .insert(tasks)
    .values({
      userId: TEST_USER,
      title: over.title ?? 'Selection test task',
      emoji: '✅',
      due: '2026-5-12',
      timeFrame: over.timeFrame ?? 30,
      ...over,
    })
    .returning()
  return row
}

describe.skipIf(!process.env.DATABASE_URL)('selection (integration)', () => {
  beforeEach(cleanup)
  afterAll(cleanup)

  it('is empty when nothing has been selected', async () => {
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('starting a timer selects that task', async () => {
    const task = await makeTask()
    await applyTimerAction(TEST_USER, task.id, { kind: 'start' })
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: task.id })
  })

  it('selects the child the user acted on, not its keeper', async () => {
    const keeper = await makeTask({ title: 'Read', timeFrame: 30 })
    const child = await makeTask({
      title: 'Finish book',
      timeFrame: 0,
      timekeeperId: keeper.id,
    })
    await applyTimerAction(TEST_USER, child.id, { kind: 'start' })
    // Selection is the picked child…
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: child.id })
    // …while the timer runs on the keeper row.
    const [keeperRow] = await db
      .select()
      .from(tasks)
      .where(eq(tasks.id, keeper.id))
    expect(keeperRow.timerStartedAt).not.toBeNull()
  })

  it('moves the pointer when a different task is selected', async () => {
    const a = await makeTask({ title: 'A' })
    const b = await makeTask({ title: 'B' })
    await applyTimerAction(TEST_USER, a.id, { kind: 'start' })
    await applyTimerAction(TEST_USER, b.id, { kind: 'start' })
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: b.id })
  })

  it('unselect pauses the running timer and clears the pointer', async () => {
    const task = await makeTask()
    await applyTimerAction(TEST_USER, task.id, { kind: 'start' })
    const result = await unselect(TEST_USER)
    expect(result).toMatchObject({ selectedTaskId: null })
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
    const [row] = await db.select().from(tasks).where(eq(tasks.id, task.id))
    expect(row.timerStartedAt).toBeNull()
  })

  it('unselect is a no-op when nothing is selected', async () => {
    expect(await unselect(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('keeps pointer and timer consistent across a Return then a new select', async () => {
    const x = await makeTask({ title: 'X' })
    const y = await makeTask({ title: 'Y' })
    await applyTimerAction(TEST_USER, x.id, { kind: 'start' })
    await unselect(TEST_USER)
    await applyTimerAction(TEST_USER, y.id, { kind: 'start' })
    // Invariant the atomic unselect protects: the pointer names exactly the
    // task whose timer is running, never a stale/null mismatch.
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: y.id })
    const [xr] = await db.select().from(tasks).where(eq(tasks.id, x.id))
    const [yr] = await db.select().from(tasks).where(eq(tasks.id, y.id))
    expect(xr.timerStartedAt).toBeNull()
    expect(yr.timerStartedAt).not.toBeNull()
  })

  it('deleting the selected task clears the pointer (ON DELETE SET NULL)', async () => {
    const task = await makeTask()
    await applyTimerAction(TEST_USER, task.id, { kind: 'start' })
    await db.delete(tasks).where(eq(tasks.id, task.id))
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('completing the selected task clears the pointer', async () => {
    // Repeating so the row is rescheduled (not deleted) — this exercises
    // clearSelectionIfTx directly, not the ON DELETE SET NULL fallback.
    const task = await makeTask({ repeat: 'Daily' })
    await applyTimerAction(TEST_USER, task.id, { kind: 'start' })
    await completeTask(TEST_USER, task.id, 0)
    const [row] = await db.select().from(tasks).where(eq(tasks.id, task.id))
    expect(row).toBeDefined() // rescheduled, still exists
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('snoozing the selected task clears the pointer', async () => {
    const task = await makeTask()
    await applyTimerAction(TEST_USER, task.id, { kind: 'start' })
    await snoozeTask(TEST_USER, task.id)
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('batch-snoozing tasks that include the selected one clears the pointer', async () => {
    const selected = await makeTask({ title: 'Selected' })
    const other = await makeTask({ title: 'Other' })
    await applyTimerAction(TEST_USER, selected.id, { kind: 'start' })
    await snoozeManyTasks(TEST_USER, [other.id, selected.id])
    expect(await getSelection(TEST_USER)).toMatchObject({ selectedTaskId: null })
  })

  it('batch-snoozing only non-selected tasks leaves the pointer untouched', async () => {
    const selected = await makeTask({ title: 'Selected' })
    const other = await makeTask({ title: 'Other' })
    await applyTimerAction(TEST_USER, selected.id, { kind: 'start' })
    await snoozeManyTasks(TEST_USER, [other.id])
    expect(await getSelection(TEST_USER)).toMatchObject({
      selectedTaskId: selected.id,
    })
  })

  it('completing a non-selected task leaves the pointer untouched', async () => {
    const selected = await makeTask({ title: 'Selected' })
    const other = await makeTask({ title: 'Other' })
    await applyTimerAction(TEST_USER, selected.id, { kind: 'start' })
    await completeTask(TEST_USER, other.id, 0)
    expect(await getSelection(TEST_USER)).toMatchObject({
      selectedTaskId: selected.id,
    })
  })

  it('snoozing a non-selected task leaves the pointer untouched', async () => {
    const selected = await makeTask({ title: 'Selected' })
    const other = await makeTask({ title: 'Other' })
    await applyTimerAction(TEST_USER, selected.id, { kind: 'start' })
    await snoozeTask(TEST_USER, other.id)
    expect(await getSelection(TEST_USER)).toMatchObject({
      selectedTaskId: selected.id,
    })
  })

  describe('Jump Back In', () => {
    const ids = async () =>
      (await getSelection(TEST_USER)).jumpBack.map((i) => i.title)
    const start = (id: string) =>
      applyTimerAction(TEST_USER, id, { kind: 'start' })

    it('lists recent selections newest first, the current one at the head', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      const c = await makeTask({ title: 'C' })
      await start(a.id)
      await start(b.id)
      await start(c.id)
      await start(a.id)
      expect(await ids()).toEqual(['A', 'C', 'B'])
    })

    it('survives Return, so the task just left is first to resume', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await start(a.id)
      await start(b.id)
      await unselect(TEST_USER)
      const sel = await getSelection(TEST_USER)
      expect(sel.selectedTaskId).toBeNull()
      expect(sel.jumpBack.map((i) => i.title)).toEqual(['B', 'A'])
    })

    it('hides a snoozed task while snoozed and brings it back when the snooze ends', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await start(a.id)
      await start(b.id)
      await snoozeTask(TEST_USER, a.id)
      expect(await ids()).toEqual(['B'])
      await db.update(tasks).set({ snooze: null }).where(eq(tasks.id, a.id))
      expect(await ids()).toEqual(['B', 'A'])
    })

    it('batch snooze hides tasks without forgetting them', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      const c = await makeTask({ title: 'C' })
      await start(a.id)
      await start(b.id)
      await start(c.id)
      await snoozeManyTasks(TEST_USER, [a.id, b.id])
      expect(await ids()).toEqual(['C'])
      await db
        .update(tasks)
        .set({ snooze: null })
        .where(eq(tasks.userId, TEST_USER))
      expect(await ids()).toEqual(['C', 'B', 'A'])
    })

    it('hides a wait-until-due task until it is due, without forgetting it', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await start(a.id)
      await start(b.id)
      // A becomes Once due with a due date in the future: Top Tasks hides it,
      // so Jump Back In does too…
      await db
        .update(tasks)
        .set({ surface: 'due', canDoEarly: false, due: '2099-1-1' })
        .where(eq(tasks.id, a.id))
      expect(await ids()).toEqual(['B'])
      // …but the stored history keeps it…
      const [state] = await db
        .select({ recent: userState.recentTaskIds })
        .from(userState)
        .where(eq(userState.userId, TEST_USER))
      expect(state.recent).toContain(a.id)
      // …so it comes back once it's due.
      await db.update(tasks).set({ due: '2026-5-12' }).where(eq(tasks.id, a.id))
      expect(await ids()).toEqual(['B', 'A'])
    })

    it('hides a task due beyond the target horizon (not yet Counting)', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await start(a.id)
      await start(b.id)
      await db.update(tasks).set({ due: '2099-1-1' }).where(eq(tasks.id, a.id))
      expect(await ids()).toEqual(['B'])
    })

    it('drops a deleted task', async () => {
      const a = await makeTask({ title: 'A' })
      const b = await makeTask({ title: 'B' })
      await start(a.id)
      await start(b.id)
      await db.delete(tasks).where(eq(tasks.id, a.id))
      expect(await ids()).toEqual(['B'])
    })

    it('keeps a completed fixed repeating task, drops a fluid one', async () => {
      const fixed = await makeTask({
        title: 'Fixed',
        repeat: 'Daily',
        timeframeType: 'fixed',
      })
      const fluid = await makeTask({
        title: 'Fluid',
        repeat: 'Daily',
        timeframeType: 'fluid',
      })
      const other = await makeTask({ title: 'Other' })
      await start(fixed.id)
      await start(fluid.id)
      await start(other.id)
      await completeTask(TEST_USER, fixed.id, 0)
      await completeTask(TEST_USER, fluid.id, 0)
      expect(await ids()).toEqual(['Other', 'Fixed'])
    })
  })
})
