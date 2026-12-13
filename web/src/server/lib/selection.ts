import { and, eq, inArray, sql } from 'drizzle-orm'

import { dropRecent, pushRecent } from '@dtn/shared/jump-back'
import { tasks, userState } from '@dtn/shared/schema'
import { isSnoozed } from '@dtn/shared/task-sorting'
import { db } from '../../db'
import type { BetweenState } from '@dtn/shared/between'
import type { JumpBackItem } from '@dtn/shared/jump-back'

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export type Selection = {
  selectedTaskId: string | null
  jumpBack: Array<JumpBackItem>
  // Between Time (ADR-0009) rides the selection poll so every device sees it.
  between: BetweenState
}

export async function getSelection(userId: string): Promise<Selection> {
  const rows = await db
    .select({
      selectedTaskId: userState.selectedTaskId,
      recentTaskIds: userState.recentTaskIds,
      betweenStartedAt: userState.betweenStartedAt,
      betweenAccumulatedSeconds: userState.betweenAccumulatedSeconds,
    })
    .from(userState)
    .where(eq(userState.userId, userId))
    .limit(1)
  const row = rows.at(0)
  const selectedTaskId = row?.selectedTaskId ?? null
  const recent = row?.recentTaskIds ?? []
  return {
    selectedTaskId,
    jumpBack: await loadJumpBack(userId, recent),
    between: {
      startedAt: row?.betweenStartedAt ?? null,
      accumulatedSeconds: row?.betweenAccumulatedSeconds ?? 0,
    },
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
// row is gone (deleted, one-off completed) or that are snoozed are skipped, so
// the next one down fills the slot.
async function loadJumpBack(
  userId: string,
  ids: ReadonlyArray<string>,
): Promise<Array<JumpBackItem>> {
  if (ids.length === 0) return []
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.userId, userId), inArray(tasks.id, [...ids])))
  const byId = new Map(rows.map((t) => [t.id, t]))
  return ids.flatMap((id) => {
    const t = byId.get(id)
    if (!t || isSnoozed(t)) return []
    return [{ id: t.id, emoji: t.emoji, title: t.title }]
  })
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

// Take a task out of Jump Back In (snoozed, or completed and not a fixed
// repeating task). No-op when it isn't there.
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
      and(
        eq(userState.userId, userId),
        eq(userState.selectedTaskId, taskId),
      ),
    )
}
