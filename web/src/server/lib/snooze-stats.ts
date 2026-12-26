import { eq, sql } from 'drizzle-orm'

import { history } from '@dtn/shared/schema'
import { db } from '../../db'

// One sample per completion: a repeating-fixed Done's N sibling rows collapse to one.
export function medianSnoozesPerCompletion(
  rows: Array<{
    id: string
    taskId: string | null
    completedAt: Date
    taskSnapshot: { snoozeCount?: number }
  }>,
): number | null {
  const samples = new Map<string, number>()
  for (const row of rows) {
    const n = row.taskSnapshot.snoozeCount
    if (typeof n !== 'number') continue
    samples.set(`${row.taskId ?? row.id}@${row.completedAt.getTime()}`, n)
  }
  const sorted = [...samples.values()].sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}

// The user's typical snoozes before done (the Stats median), for the
// Stuck-task nudge (shared/src/stuck.ts). Reads only the columns the median
// needs, not the whole snapshot.
export async function getSnoozeBaseline(
  userId: string,
): Promise<{ typicalSnoozes: number | null }> {
  const rows = await db
    .select({
      id: history.id,
      taskId: history.taskId,
      completedAt: history.completedAt,
      snoozeCount: sql<number | null>`(${history.taskSnapshot}->>'snoozeCount')::int`,
    })
    .from(history)
    .where(eq(history.userId, userId))
  return {
    typicalSnoozes: medianSnoozesPerCompletion(
      rows.map((r) => ({
        id: r.id,
        taskId: r.taskId,
        completedAt: r.completedAt,
        taskSnapshot:
          r.snoozeCount === null ? {} : { snoozeCount: Number(r.snoozeCount) },
      })),
    ),
  }
}
