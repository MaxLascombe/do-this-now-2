import { and, eq } from 'drizzle-orm'

import { getUserLocalNow, getUserToday } from '@dtn/shared/helpers'
import { taskEvents, tasks } from '@dtn/shared/schema'
import {
  normalizeRepeatExceptions,
  normalizeRepeatMode,
  repeatUntilBeforeDue,
} from '@dtn/shared/task-input'
import { showsInTopTasks, sortTasks } from '@dtn/shared/task-sorting'
import { UNCLASSIFIED, linkOf, resolveLink } from '@dtn/shared/goals'
import { assertGoal } from './goals'
import { getUserSettings } from './settings'
import { ceilTaskTime } from '@dtn/shared/timer-utils'
import { db } from '../../db'
import { syncLockScreenSoon } from './lockscreen'
import { lockSelectedIdTx } from './selection'
import {
  clockRunningForTx,
  currentTimerSeconds,
  settleClockTx,
} from './timer'
import type { TaskLink } from '@dtn/shared/goals'
import type { TaskInput } from '@dtn/shared/task-input'
import type { Task } from '@dtn/shared/schema'
import type { Conn } from './timer-core'

export {
  repeatOptionSchema,
  repeatUnitSchema,
  repeatWeekdaysSchema,
  subTaskSchema,
  taskInputSchema,
  type TaskInput,
} from '@dtn/shared/task-input'

// Two keeper-rules are enforced app-side (they need a DB read so can't be
// CHECK constraints): the keeper must itself be a fixed, non-zero-time
// task. Throws a friendly Error with a 400-shaped message that the REST
// route surfaces verbatim.
async function assertKeeperEligible(
  userId: string,
  keeperId: string,
  conn: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<void> {
  const keeper = (
    await conn
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.id, keeperId)))
      .limit(1)
  ).at(0)
  if (!keeper) {
    throw new Error('Timekeeper not found')
  }
  if (keeper.timeframeType !== 'fixed') {
    throw new Error('Timekeeper must be a fixed-type task')
  }
  if (!(keeper.timeFrame > 0)) {
    throw new Error('Timekeeper must have a non-zero time frame')
  }
}

// Count children (tasks pointing at `id` as their timekeeper). Used by
// updateTask + deleteTask to refuse incompatible changes with a clear
// message before Postgres' FK RESTRICT bites us.
async function countChildren(
  userId: string,
  id: string,
  conn: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<number> {
  const rows = await conn
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), eq(tasks.timekeeperId, id)))
  return rows.length
}

// `conn` lets a transaction read its own uncommitted writes (the auto-flow
// ranks the Top Tasks inside the Done/Snooze transaction).
export async function listTasks(
  userId: string,
  conn: Conn = db,
): Promise<Array<Task>> {
  const rows = await conn.select().from(tasks).where(eq(tasks.userId, userId))
  return rows.map(ceilTaskTime)
}

export async function listTopTasks(
  userId: string,
  tzOffsetMin: number,
  conn: Conn = db,
): Promise<Array<Task>> {
  const all = await listTasks(userId, conn)
  const { todayDate } = getUserToday(tzOffsetMin)
  const { horizonDays } = await getUserSettings(userId)
  const visible = all.filter((t) => showsInTopTasks(t, todayDate, horizonDays))
  sortTasks(visible, todayDate, getUserLocalNow(tzOffsetMin))
  return visible
}

export async function getTask(
  userId: string,
  id: string,
): Promise<Task | null> {
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
    .limit(1)
  return rows[0] ? ceilTaskTime(rows[0]) : null
}

// Keep the Surface gate and its legacy canDoEarly shadow consistent no
// matter which one the client sent (older clients send only canDoEarly).
function normalizeSurface(input: TaskInput): TaskInput {
  const surface =
    input.surface ?? (input.canDoEarly === false ? 'due' : 'anytime')
  return { ...input, surface, canDoEarly: surface !== 'due' }
}

export async function createTask(
  userId: string,
  rawInput: TaskInput,
): Promise<Task> {
  // A brand-new task has no children, so it can't be a Keeper yet.
  const input = normalizeRepeatExceptions(
    normalizeRepeatMode(
      {
        ...normalizeSurface(rawInput),
        repeatUntil: rawInput.repeatUntil ?? null,
      },
      { isKeeper: false },
    ),
  )
  const created = await db.transaction(async (tx) => {
    if (input.timekeeperId) {
      await assertKeeperEligible(userId, input.timekeeperId, tx)
    }
    const link = resolveLink(input, UNCLASSIFIED)
    if (link.goalId) await assertGoal(tx, userId, link.goalId)
    const [row] = await tx
      .insert(tasks)
      .values({ ...input, ...link, userId })
      .returning()
    // Creating a task is a task action: keep a clock running, ending any
    // Pause (ADR-0009, settleClockTx).
    await settleClockTx(tx, userId, new Date())
    return ceilTaskTime(row)
  })
  syncLockScreenSoon(userId)
  return created
}

// A client that predates Repeat until sends no `repeatUntil`: keep the
// stored one rather than wiping it — unless the edit moved the due date
// past it, where it can no longer apply (the schema can't see the stored
// value, so this is the only place that case is caught).
async function resolveRepeatUntil(
  conn: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
  id: string,
  input: TaskInput,
): Promise<TaskInput> {
  if (input.repeatUntil !== undefined) return input
  const row = (
    await conn
      .select({ repeatUntil: tasks.repeatUntil })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
      .limit(1)
  ).at(0)
  const kept = { ...input, repeatUntil: row?.repeatUntil ?? null }
  return repeatUntilBeforeDue(kept) ? { ...kept, repeatUntil: null } : kept
}

// Only reads the row when the client sent a link: one that predates goals
// sends neither field, and the stored link stays (resolveLink).
async function resolveLinkTx(
  conn: Conn,
  userId: string,
  id: string,
  input: TaskInput,
): Promise<TaskLink | undefined> {
  if (input.goalId === undefined && input.upkeep === undefined) return undefined
  const row = (
    await conn
      .select({ goalId: tasks.goalId, upkeep: tasks.upkeep })
      .from(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
      .limit(1)
  ).at(0)
  const link = resolveLink(input, linkOf(row ?? {}))
  if (link.goalId && link.goalId !== row?.goalId)
    await assertGoal(conn, userId, link.goalId)
  return link
}

export async function updateTask(
  userId: string,
  id: string,
  rawInput: TaskInput,
): Promise<Task | null> {
  const surfaced = normalizeSurface(rawInput)
  const result = await db.transaction(async (tx) => {
    // A Keeper (has children) keeps its stored type even as a one-off.
    const childCount = await countChildren(userId, id, tx)
    // A client that doesn't send the "Except" ranges keeps the stored ones.
    const repeatExceptions =
      surfaced.repeatExceptions ??
      (
        await tx
          .select({ r: tasks.repeatExceptions })
          .from(tasks)
          .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
          .limit(1)
      ).at(0)?.r ??
      []
    const input = normalizeRepeatExceptions(
      normalizeRepeatMode(
        await resolveRepeatUntil(tx, userId, id, {
          ...surfaced,
          repeatExceptions,
        }),
        { isKeeper: childCount > 0 },
      ),
    )
    if (input.timekeeperId) {
      // Self-reference is also blocked by the CHECK constraint, but check
      // here too for a friendlier error.
      if (input.timekeeperId === id) {
        throw new Error('A task cannot be its own timekeeper')
      }
      await assertKeeperEligible(userId, input.timekeeperId, tx)
    }
    const link = await resolveLinkTx(tx, userId, id, input)
    // If this task is itself a keeper (has children), block transitions
    // that would invalidate the keeper rules: can't go fluid, can't go
    // zero-time. Force the user to detach children first.
    if (childCount > 0) {
      if (input.timeframeType !== 'fixed') {
        throw new Error(
          `${childCount} task${childCount === 1 ? '' : 's'} track time under this one — detach them before switching to fluid.`,
        )
      }
      if (input.timeFrame === 0) {
        throw new Error(
          `${childCount} task${childCount === 1 ? '' : 's'} track time under this one — detach them before removing the time frame.`,
        )
      }
    }
    const row = (
      await tx
        .update(tasks)
        .set({ ...input, ...link, updatedAt: new Date() })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
        .returning()
    ).at(0)
    // An edit (a subtask tick included) is a task action: keep a clock
    // running (ADR-0009, settleClockTx).
    if (row) await settleClockTx(tx, userId, new Date())
    return row ? ceilTaskTime(row) : null
  })
  // Edits to the Selected Task's title/emoji/target refresh its
  // lock-screen face. Lib-level so both entry points fire it.
  syncLockScreenSoon(userId)
  return result
}

export async function deleteTask(userId: string, id: string): Promise<void> {
  // Record the 'deleted' event BEFORE the actual DELETE — the FK on
  // task_events.task_id sets to NULL on cascade, so the event row
  // survives, but inserting before keeps the link populated while the
  // task exists. Also surface a friendly error when the DB's FK RESTRICT
  // would block the delete (this task is a keeper for other tasks).
  await db.transaction(async (tx) => {
    const childCount = await countChildren(userId, id, tx)
    if (childCount > 0) {
      throw new Error(
        `Can't delete: ${childCount} task${childCount === 1 ? '' : 's'} track time under this one. Detach them first.`,
      )
    }
    // Deleting the Selected Task conserves its time (ADR-0009): its banked
    // seconds move into Between Time — running if its clock was — and
    // nothing is selected. A Child's time is already on its Keeper, so only
    // the clock carries on. Read before the DELETE: the FK nulls the pointer.
    const now = new Date()
    const wasSelected = (await lockSelectedIdTx(tx, userId)) === id
    let carry = 0
    const carryOn = wasSelected && (await clockRunningForTx(tx, userId, id))
    if (wasSelected) {
      const rows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
        .limit(1)
      const task = rows.at(0)
      if (task && !task.timekeeperId) carry = currentTimerSeconds(task, now)
    }
    await tx.insert(taskEvents).values({ userId, taskId: id, kind: 'deleted' })
    await tx
      .delete(tasks)
      .where(and(eq(tasks.userId, userId), eq(tasks.id, id)))
    // Then the clock-keeps-running rule: nothing Selected and no task
    // running → Between Time runs (unless the user paused it).
    await settleClockTx(tx, userId, now, { seconds: carry, carryOn })
  })
  // Deleting the Selected Task clears the pointer via the FK with no app
  // code running — this hook is the only thing that ends its activity.
  syncLockScreenSoon(userId)
}
