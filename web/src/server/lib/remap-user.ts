import { count, eq } from 'drizzle-orm'

import {
  dailyProgress,
  goals,
  history,
  livePushTokens,
  lockScreenDevices,
  taskEvents,
  tasks,
  userSettings,
  userState,
} from '@dtn/shared/schema'
import type { db as Db } from '../../db'

type Tx = Parameters<Parameters<typeof Db.transaction>[0]>[0]

// Every table keyed by a Clerk user id; a test keeps this in step with the schema.
export const USER_TABLES = {
  goals,
  tasks,
  history,
  taskEvents,
  dailyProgress,
  userSettings,
  userState,
  lockScreenDevices,
  livePushTokens,
} as const

export type RowCounts = Record<keyof typeof USER_TABLES, number>

export async function countUserRows(
  tx: Tx | typeof Db,
  userId: string,
): Promise<RowCounts> {
  const out = {} as RowCounts
  for (const [name, table] of Object.entries(USER_TABLES)) {
    const [row] = await tx
      .select({ n: count() })
      .from(table)
      .where(eq(table.userId, userId))
    out[name as keyof RowCounts] = row.n
  }
  return out
}

// Moves all of fromId's data to toId. Refuses if toId already owns real data.
export async function remapUserId(
  tx: Tx,
  fromId: string,
  toId: string,
): Promise<RowCounts> {
  if (fromId === toId) throw new Error('from and to user ids are the same')
  const target = await countUserRows(tx, toId)
  if (target.tasks > 0 || target.history > 0 || target.taskEvents > 0) {
    throw new Error(
      `${toId} already has tasks or history; refusing to merge accounts`,
    )
  }
  // The new account's auto-created settings/state/devices would collide on primary keys.
  for (const table of Object.values(USER_TABLES)) {
    await tx.delete(table).where(eq(table.userId, toId))
  }
  const moved = {} as RowCounts
  for (const [name, table] of Object.entries(USER_TABLES)) {
    const rows = await tx
      .update(table)
      .set({ userId: toId })
      .where(eq(table.userId, fromId))
      .returning({ userId: table.userId })
    moved[name as keyof RowCounts] = rows.length
  }
  return moved
}
