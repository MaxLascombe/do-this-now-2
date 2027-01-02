import { and, asc, eq, gte, lt, sql } from 'drizzle-orm'

import { GOAL_TIME_DAYS } from '@dtn/shared/goals'
import { DAY_MS } from '@dtn/shared/time'
import { history, taskEvents, tasks } from '@dtn/shared/schema'
import { listGoals } from './goals'
import { db } from '../../db'
import { aggregateTimeBreakdown } from './time-breakdown-aggregate'
import type { GoalTime } from '@dtn/shared/goals'
import type { RepeatOption } from '@dtn/shared/types'
import type { BreakdownPeriod, TimeBreakdown } from './time-breakdown-aggregate'

// Tracked time per task over a period, against the one before it. Reads only
// the snapshot fields it needs: a long range can span thousands of rows.
export async function getTimeBreakdown(
  userId: string,
  period: BreakdownPeriod,
  limit: number,
): Promise<TimeBreakdown> {
  const snapshot = history.taskSnapshot
  const [rows, liveTasks, snoozes, goals] = await Promise.all([
    db
      .select({
        taskId: history.taskId,
        snapshotId: sql<string | null>`${snapshot}->>'id'`,
        title: sql<string>`coalesce(${snapshot}->>'title', '')`,
        emoji: sql<string | null>`${snapshot}->>'emoji'`,
        repeat: sql<RepeatOption | null>`${snapshot}->>'repeat'`,
        timeFrame: sql<
          number | null
        >`(${snapshot}->>'timeFrame')::double precision`,
        goalId: sql<string | null>`${snapshot}->>'goalId'`,
        upkeep: sql<boolean>`coalesce((${snapshot}->>'upkeep')::boolean, false)`,
        actualSeconds: history.actualSeconds,
        completedAt: history.completedAt,
      })
      .from(history)
      .where(
        and(
          eq(history.userId, userId),
          gte(history.completedAt, period.previousStart),
          lt(history.completedAt, period.end),
        ),
      )
      .orderBy(asc(history.completedAt)),
    db
      .select({
        id: tasks.id,
        title: tasks.title,
        emoji: tasks.emoji,
        repeat: tasks.repeat,
        goalId: tasks.goalId,
        upkeep: tasks.upkeep,
      })
      .from(tasks)
      .where(eq(tasks.userId, userId)),
    db
      .select({
        taskId: taskEvents.taskId,
        count: sql<number>`count(*)::int`,
      })
      .from(taskEvents)
      .where(
        and(
          eq(taskEvents.userId, userId),
          eq(taskEvents.kind, 'snoozed'),
          gte(taskEvents.at, period.start),
          lt(taskEvents.at, period.end),
        ),
      )
      .groupBy(taskEvents.taskId),
    listGoals(userId),
  ])
  return aggregateTimeBreakdown(
    { rows, liveTasks, snoozes, goals },
    period,
    limit,
  )
}

// The Goals page: the breakdown's own goal figures, so the page and the
// weekly review can't disagree.
export async function getGoalTime(
  userId: string,
  tzOffsetMin: number,
  now: Date = new Date(),
): Promise<Array<GoalTime>> {
  const local = now.getTime() - tzOffsetMin * 60_000
  const todayStart = Math.floor(local / DAY_MS) * DAY_MS + tzOffsetMin * 60_000
  const start = new Date(todayStart - (GOAL_TIME_DAYS - 1) * DAY_MS)
  const end = new Date(todayStart + DAY_MS)
  const { goals } = await getTimeBreakdown(
    userId,
    { previousStart: start, start, end },
    0,
  )
  return goals.map(({ goal, trackedMinutes, sharePercent }) => ({
    goal,
    trackedMinutes,
    sharePercent,
  }))
}
