import { eq } from 'drizzle-orm'

import { userState } from '@dtn/shared/schema'
import { betweenSeconds } from '@dtn/shared/between'
import type { db } from '../../db'
import type { BetweenAction } from '@dtn/shared/between'

// Between Time (ADR-0009): the clock while nothing is Selected. Lives on the
// per-user user_state row beside the Selected Task pointer, with the same
// running/banked math as a task timer. Everything here takes a connection so
// it commits atomically with the select / unselect / delete that moves time
// in or out of it.

type Conn = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

export type BetweenRow = {
  betweenStartedAt: Date | null
  betweenAccumulatedSeconds: number
}

// Lock (creating if absent) the user's state row and return its Between Time.
// FOR UPDATE so two devices racing a select can't both take the same seconds.
async function lockBetweenTx(
  conn: Conn,
  userId: string,
  now: Date,
): Promise<BetweenRow> {
  await conn
    .insert(userState)
    .values({ userId, updatedAt: now })
    .onConflictDoNothing({ target: userState.userId })
  const rows = await conn
    .select({
      betweenStartedAt: userState.betweenStartedAt,
      betweenAccumulatedSeconds: userState.betweenAccumulatedSeconds,
    })
    .from(userState)
    .where(eq(userState.userId, userId))
    .for('update')
  return rows[0]
}

async function writeBetweenTx(
  conn: Conn,
  userId: string,
  next: BetweenRow,
): Promise<void> {
  await conn
    .update(userState)
    .set(next)
    .where(eq(userState.userId, userId))
}

// Add `seconds` to Between Time; `run` also starts it if paused. A clock
// already running keeps its start time — the seconds go onto the bank, which
// is exact without rebasing — so settling never restarts it.
export async function addToBetweenTx(
  conn: Conn,
  userId: string,
  seconds: number,
  run: boolean,
  now: Date,
): Promise<void> {
  if (seconds <= 0 && !run) return
  const row = await lockBetweenTx(conn, userId, now)
  if (seconds <= 0 && row.betweenStartedAt) return
  await writeBetweenTx(conn, userId, {
    betweenAccumulatedSeconds: Math.max(
      0,
      row.betweenAccumulatedSeconds + seconds,
    ),
    betweenStartedAt: row.betweenStartedAt ?? (run ? now : null),
  })
}

// Take all of Between Time (the Select path): zero it and return the seconds
// so the caller adds them to the selected task's timer in the same tx.
export async function takeBetweenTx(
  conn: Conn,
  userId: string,
  now: Date,
): Promise<number> {
  const row = await lockBetweenTx(conn, userId, now)
  const seconds = betweenSeconds(row, now)
  if (row.betweenStartedAt === null && row.betweenAccumulatedSeconds === 0) {
    return 0
  }
  await writeBetweenTx(conn, userId, {
    betweenStartedAt: null,
    betweenAccumulatedSeconds: 0,
  })
  return seconds
}

// Record (a Date) or end (null) a Pause the user made (ADR-0009, "a Pause
// holds until you act"). Set by the Pause control of a task timer or Between
// Time; cleared wherever a clock starts. While set, keepClock starts nothing.
export async function setClockPausedTx(
  conn: Conn,
  userId: string,
  at: Date | null,
): Promise<void> {
  await conn
    .update(userState)
    .set({ clockPausedAt: at })
    .where(eq(userState.userId, userId))
}

// The Between Time widget's controls. `start` only resumes while nothing is
// Selected — a Selected Task owns the clock then. Returns the new state.
export async function applyBetweenActionTx(
  conn: Conn,
  userId: string,
  action: BetweenAction,
  selectedTaskId: string | null,
  now: Date,
): Promise<BetweenRow> {
  const row = await lockBetweenTx(conn, userId, now)
  const current = betweenSeconds(row, now)
  let next: BetweenRow = row
  switch (action.kind) {
    case 'start':
      if (!row.betweenStartedAt && !selectedTaskId) {
        next = { betweenAccumulatedSeconds: current, betweenStartedAt: now }
      }
      break
    case 'pause':
      if (row.betweenStartedAt) {
        next = { betweenAccumulatedSeconds: current, betweenStartedAt: null }
      }
      break
    case 'add':
      next = {
        betweenAccumulatedSeconds: Math.max(0, current + action.seconds),
        betweenStartedAt: row.betweenStartedAt ? now : null,
      }
      break
    case 'reset':
      next = { betweenAccumulatedSeconds: 0, betweenStartedAt: null }
      break
  }
  if (next !== row) await writeBetweenTx(conn, userId, next)
  // Pause holds until the user acts; Resume ends it (ADR-0009).
  if (action.kind === 'pause') await setClockPausedTx(conn, userId, now)
  if (action.kind === 'start' && next.betweenStartedAt) {
    await setClockPausedTx(conn, userId, null)
  }
  return next
}
