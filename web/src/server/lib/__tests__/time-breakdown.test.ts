import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'

import { history, taskEvents, tasks } from '@dtn/shared/schema'

import { db } from '../../../db'
import { getTimeBreakdown } from '../time-breakdown'

// The queries behind get_time_breakdown. Integration tests; skipped without DATABASE_URL.

const TEST_USER = 'user_vitest_time_breakdown'

async function cleanup() {
  await db.delete(taskEvents).where(eq(taskEvents.userId, TEST_USER))
  await db.delete(history).where(eq(history.userId, TEST_USER))
  await db.delete(tasks).where(eq(tasks.userId, TEST_USER))
}

describe.skipIf(!process.env.DATABASE_URL)(
  'getTimeBreakdown (integration)',
  () => {
    beforeEach(cleanup)
    afterAll(cleanup)

    it('reads completions and snoozes inside the period, end exclusive', async () => {
      const [task] = await db
        .insert(tasks)
        .values({
          userId: TEST_USER,
          title: 'Wrap gifts',
          emoji: '🎁',
          due: '2026-12-25',
          repeat: 'Daily',
          timeFrame: 12.5,
        })
        .returning()
      const start = new Date('2026-11-01T00:00:00Z')
      const end = new Date('2026-12-01T00:00:00Z')
      const at = (completedAt: string, actualSeconds: number | null) => ({
        userId: TEST_USER,
        taskId: task.id,
        taskSnapshot: task,
        actualSeconds,
        completedAt: new Date(completedAt),
      })
      await db
        .insert(history)
        .values([
          at('2026-09-30T23:59:59Z', 60),
          at('2026-10-01T00:00:00Z', 300),
          at('2026-11-01T00:00:00Z', 600),
          at('2026-11-30T23:59:59Z', null),
          at('2026-12-01T00:00:00Z', 60),
        ])
      const snooze = (taskId: string | null, when: string) => ({
        userId: TEST_USER,
        taskId,
        kind: 'snoozed' as const,
        at: new Date(when),
      })
      await db
        .insert(taskEvents)
        .values([
          snooze(task.id, '2026-10-31T23:59:59Z'),
          snooze(task.id, '2026-11-02T00:00:00Z'),
          snooze(task.id, '2026-11-03T00:00:00Z'),
          snooze(null, '2026-11-03T00:00:00Z'),
          { ...snooze(null, '2026-11-03T00:00:00Z'), kind: 'deleted' as const },
        ])

      const result = await getTimeBreakdown(
        TEST_USER,
        { previousStart: new Date('2026-10-01T00:00:00Z'), start, end },
        50,
      )
      expect(result.tasks).toHaveLength(1)
      expect(result.tasks[0]).toMatchObject({
        title: 'Wrap gifts',
        emoji: '🎁',
        taskId: task.id,
        repeat: 'Daily',
        completions: 2,
        trackedMinutes: 22.5,
        plannedMinutes: 25,
        estimatedCompletions: 1,
        snoozes: 2,
        trend: { previousCompletions: 1, previousTrackedMinutes: 5 },
      })
      expect(result.totals).toMatchObject({
        snoozes: 3,
        unattributedSnoozes: 1,
      })
    })
  },
)
