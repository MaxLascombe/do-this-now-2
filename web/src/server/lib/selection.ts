import { and, eq, inArray, sql } from 'drizzle-orm'

import { dropRecent, pushRecent, resolveJumpBack } from '@dtn/shared/jump-back'
import { tasks, userState } from '@dtn/shared/schema'
import { getUserToday } from '@dtn/shared/helpers'
import { db } from '../../db'
import { getUserSettings } from './settings'
import type { BetweenState } from '@dtn/shared/between'
import type { JumpBackItem } from '@dtn/shared/jump-back'

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export type Selection = {
  selectedTaskId: string | null
  jumpBack: Array<JumpBackItem>
  // Between Time (ADR-0009) rides the selection poll so every device sees it.
  between: BetweenState
  // The task the clock is lent to while its editor is open (clock keeper).
  lentTaskId: string | null
  // When the user paused the clock, until an explicit action resumes it
  // (ADR-0009): while set, the clock keeper starts nothing.
  clockPausedAt: string | null
}

// `tzOffsetMin` resolves the user's "today" for Jump Back In's visibility
// filter (same gate as the Top Tasks). Callers that only read the pointer
// or Between Time (the lock screen) can leave it at 0.
export async function getSelection(
  userId: string,
  tzOffsetMin = 0,
): Promise<Selection> {
  const rows = await db
    .select({
      selectedTaskId: userState.selectedTaskId,
      recentTaskIds: userState.recentTaskIds,
      betweenStartedAt: userState.betweenStartedAt,
      betweenAccumulatedSeconds: userState.betweenAccumulatedSeconds,
      lentTaskId: userState.lentTaskId,
      clockPausedAt: userState.clockPausedAt,
    })
    .from(userState)
    .where(eq(userState.userId, userId))
    .limit(1)
  const row = rows.at(0)
  const selectedTaskId = row?.selectedTaskId ?? null
  const recent = row?.recentTaskIds ?? []
  return {
    selectedTaskId,
    jumpBack: await loadJumpBack(userId, recent, tzOffsetMin),
    between: {
      startedAt: row?.betweenStartedAt ?? null,
      accumulatedSeconds: row?.betweenAccumulatedSeconds ?? 0,
    },
    lentTaskId: row?.lentTaskId ?? null,
    clockPausedAt: row?.clockPausedAt?.toISOString() ?? null,
  }
}

// The Selected Task pointer, row-locked for the rest of the transaction so a
// concurrent select on another device queues behind the caller. Read before
// an action that may unselect the task — after it, a one-off's delete has
// already nulled the pointer through the FK.
export async function lockSelectedIdTx(
  conn: Conn,
  userId: string,
): Promise<string | null> {
  const rows = await conn
    .select({ selectedTaskId: userState.selectedTaskId })
    .from(userState)
    .where(eq(userState.userId, userId))
    .for('update')
  return rows.at(0)?.selectedTaskId ?? null
}

// Resolve stored recent ids to resumable tasks, keeping their order. Ids whose
// row is gone (deleted, one-off completed) are skipped, and so is anything the
// Top Tasks would hide (resolveJumpBack → isVisibleInTopTasks: snoozed, not
// yet Counting, Once due and not yet due), so the next one down fills the slot. Hidden ids are
// filtered here, at read time, and stay in the stored history — a task
// reappears once it becomes visible again (e.g. its due date arrives).
async function loadJumpBack(
  userId: string,
  ids: ReadonlyArray<string>,
  tzOffsetMin: number,
): Promise<Array<JumpBackItem>> {
  if (ids.length === 0) return []
  const [rows, { horizonDays }] = await Promise.all([
    db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, userId), inArray(tasks.id, [...ids]))),
    getUserSettings(userId),
  ])
  const now = new Date()
  const { todayDate } = getUserToday(tzOffsetMin, now)
  return resolveJumpBack(ids, rows, todayDate, horizonDays, now)
}

// Push a just-selected task onto the head of Jump Back In. Runs inside the
// start-timer transaction, after the user_state row has been upserted.
export async function pushRecentTx(
  conn: Conn,
  userId: string,
  taskId: string,
): Promise<void> {
  const rows = await conn
    .select({ recentTaskIds: userState.recentTaskIds })
    .from(userState)
    .where(eq(userState.userId, userId))
    .for('update')
  const next = pushRecent(rows[0]?.recentTaskIds ?? [], taskId)
  await conn
    .update(userState)
    .set({ recentTaskIds: next })
    .where(eq(userState.userId, userId))
}

// Take a task out of Jump Back In (completed and not a fixed repeating task).
// Snoozing never removes: a snoozed task is only hidden at read time.
// No-op when it isn't there.
export async function dropRecentTx(
  conn: Conn,
  userId: string,
  taskId: string,
): Promise<void> {
  const rows = await conn
    .select({ recentTaskIds: userState.recentTaskIds })
    .from(userState)
    .where(
      and(
        eq(userState.userId, userId),
        sql`${userState.recentTaskIds} @> ${JSON.stringify([taskId])}::jsonb`,
      ),
    )
    .for('update')
  if (rows.length === 0) return
  await conn
    .update(userState)
    .set({ recentTaskIds: dropRecent(rows[0].recentTaskIds, taskId) })
    .where(eq(userState.userId, userId))
}

// Upsert the selection pointer. Takes a connection so it can run inside the
// timer transaction — selecting a task and starting its timer commit together.
export async function setSelectionTx(
  conn: Conn,
  userId: string,
  selectedTaskId: string | null,
  now: Date,
): Promise<void> {
  await conn
    .insert(userState)
    .values({ userId, selectedTaskId, updatedAt: now })
    .onConflictDoUpdate({
      target: userState.userId,
      set: { selectedTaskId, updatedAt: now },
    })
  // Every select (start, Done's auto-flow) lands here — record it for
  // Jump Back In in the same transaction.
  if (selectedTaskId) await pushRecentTx(conn, userId, selectedTaskId)
}

// Drop the Selected Task pointer, but only if it currently points at
// `taskId`. Runs inside the complete/snooze transaction so a task that
// leaves the active list also leaves the Focus View — while never
// disturbing a pointer aimed at some other task.
export async function clearSelectionIfTx(
  conn: Conn,
  userId: string,
  taskId: string,
  now: Date,
): Promise<void> {
  await conn
    .update(userState)
    .set({ selectedTaskId: null, updatedAt: now })
    .where(
      and(eq(userState.userId, userId), eq(userState.selectedTaskId, taskId)),
    )
}
