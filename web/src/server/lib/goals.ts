import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'

import { goals, history, tasks } from '@dtn/shared/schema'
import { db } from '../../db'
import { normalizeTitle } from './normalize-title'
import type { Goal, GoalUpdate, TaskLink } from '@dtn/shared/goals'
import type { Conn } from './timer-core'

// REST routes map these to 404 and 409.
export class GoalNotFoundError extends Error {}
export class GoalNameTakenError extends Error {}

const toGoal = (row: typeof goals.$inferSelect): Goal => ({
  id: row.id,
  name: row.name,
  archived: row.archivedAt !== null,
})

// Oldest first, archived ones included.
export async function listGoals(userId: string): Promise<Array<Goal>> {
  const rows = await db
    .select()
    .from(goals)
    .where(eq(goals.userId, userId))
    .orderBy(asc(goals.createdAt))
  return rows.map(toGoal)
}

export async function goalExists(
  conn: Conn,
  userId: string,
  id: string,
): Promise<boolean> {
  const rows = await conn
    .select({ id: goals.id })
    .from(goals)
    .where(and(eq(goals.userId, userId), eq(goals.id, id)))
  return rows.length > 0
}

export async function assertGoal(
  conn: Conn,
  userId: string,
  id: string,
): Promise<void> {
  if (!(await goalExists(conn, userId, id))) throw new Error('Goal not found')
}

// Two goals with one name can't be told apart in the picker or the breakdown.
async function assertNameFree(
  userId: string,
  name: string,
  exceptId?: string,
): Promise<void> {
  const taken = (
    await db
      .select({ archivedAt: goals.archivedAt })
      .from(goals)
      .where(
        and(
          eq(goals.userId, userId),
          eq(sql`lower(${goals.name})`, name.toLowerCase()),
          exceptId ? ne(goals.id, exceptId) : undefined,
        ),
      )
      .limit(1)
  ).at(0)
  if (!taken) return
  throw new GoalNameTakenError(
    taken.archivedAt
      ? `There's an archived goal called "${name}". Restore it instead.`
      : `There's already a goal called "${name}".`,
  )
}

export async function createGoal(userId: string, name: string): Promise<Goal> {
  await assertNameFree(userId, name)
  const [row] = await db.insert(goals).values({ userId, name }).returning()
  return toGoal(row)
}

export async function updateGoal(
  userId: string,
  id: string,
  { name, archived }: GoalUpdate,
): Promise<Goal> {
  if (name !== undefined) await assertNameFree(userId, name, id)
  const now = new Date()
  const row = (
    await db
      .update(goals)
      .set({
        name,
        archivedAt: archived === undefined ? undefined : archived ? now : null,
        updatedAt: now,
      })
      .where(and(eq(goals.userId, userId), eq(goals.id, id)))
      .returning()
  ).at(0)
  if (!row) throw new GoalNotFoundError('Goal not found')
  return toGoal(row)
}

export type TaskLinkInput = TaskLink & { taskId: string }

// Apply many links at once, all or nothing. Ids that match no task come back
// in notFound; the rest are saved.
//
// A finished task has no row left, so its link goes into the snapshots of its
// history. Like the time breakdown, that covers every gone task with the same
// last title, so a one-off recreated each month is linked once.
export async function setTaskLinks(
  userId: string,
  links: ReadonlyArray<TaskLinkInput>,
): Promise<{
  live: Array<string>
  finished: Array<string>
  notFound: Array<string>
}> {
  return db.transaction(async (tx) => {
    const goalIds = new Set(links.flatMap((l) => (l.goalId ? [l.goalId] : [])))
    for (const id of goalIds) await assertGoal(tx, userId, id)

    const now = new Date()
    const live: Array<string> = []
    const gone: Array<TaskLinkInput> = []
    for (const link of links) {
      const updated = await tx
        .update(tasks)
        .set({ goalId: link.goalId, upkeep: link.upkeep, updatedAt: now })
        .where(and(eq(tasks.userId, userId), eq(tasks.id, link.taskId)))
        .returning({ id: tasks.id })
      if (updated.length > 0) live.push(link.taskId)
      else gone.push(link)
    }
    if (gone.length === 0) return { live, finished: [], notFound: [] }

    const snapshotId = sql<string | null>`${history.taskSnapshot}->>'id'`
    const rows = await tx
      .select({
        id: history.id,
        taskId: snapshotId,
        title: sql<string>`coalesce(${history.taskSnapshot}->>'title', '')`,
      })
      .from(history)
      .leftJoin(tasks, eq(sql`${tasks.id}::text`, snapshotId))
      .where(and(eq(history.userId, userId), isNull(tasks.id)))
      .orderBy(asc(history.completedAt))
    const lastTitle = new Map<string, string>()
    for (const r of rows) if (r.taskId) lastTitle.set(r.taskId, r.title)
    const keyOf = (r: (typeof rows)[number]) =>
      normalizeTitle((r.taskId && lastTitle.get(r.taskId)) || r.title)

    const finished: Array<string> = []
    const notFound: Array<string> = []
    for (const { taskId, goalId, upkeep } of gone) {
      const title = lastTitle.get(taskId)
      if (title === undefined) {
        notFound.push(taskId)
        continue
      }
      const key = normalizeTitle(title)
      const ids = rows.filter((r) => keyOf(r) === key).map((r) => r.id)
      await tx
        .update(history)
        .set({
          taskSnapshot: sql`${history.taskSnapshot} || ${JSON.stringify({ goalId, upkeep })}::jsonb`,
        })
        .where(and(eq(history.userId, userId), inArray(history.id, ids)))
      finished.push(taskId)
    }
    return { live, finished, notFound }
  })
}
