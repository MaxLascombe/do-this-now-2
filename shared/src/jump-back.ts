// Jump Back In (CONTEXT.md): the user's most recently Selected tasks, so one
// tap resumes a task being juggled. Pure list rules shared by the server
// (which stores the ids) and the clients (which reorder optimistically).
import { isVisibleInTopTasks } from './task-sorting'
import type { Task } from './types'

// How many recent ids the server keeps. Deeper than what's shown so a task
// that drops out (completed, deleted) or is hidden (snoozed, not yet Counting)
// is backfilled by the next one.
export const JUMP_BACK_DEPTH = 10
// How many the panel shows.
export const JUMP_BACK_SHOWN = 3

export type JumpBackItem = {
  id: string
  emoji: string
  title: string
  // The task's timer, for the panel's "1h05 spent" chip. Optional: a cache
  // persisted before these fields existed lacks them (→ no chip).
  timerAccumulatedSeconds?: number
  timerStartedAt?: Date | null
  // When the row was last written, so the chip can tell whether this read or
  // a cached copy of the task is fresher. Optional for the same reason.
  updatedAt?: Date | string
}

export function toJumpBackItem(t: Task): JumpBackItem {
  return {
    id: t.id,
    emoji: t.emoji,
    title: t.title,
    timerAccumulatedSeconds: t.timerAccumulatedSeconds,
    timerStartedAt: t.timerStartedAt,
    updatedAt: t.updatedAt,
  }
}

type TimerCopy = Pick<Task, 'timerStartedAt' | 'timerAccumulatedSeconds'> & {
  updatedAt?: Date | string
}

const writtenAt = (c: { updatedAt?: Date | string }): number =>
  c.updatedAt ? new Date(c.updatedAt).getTime() || 0 : 0

// The most recently written of several copies of one task (per-task cache,
// list caches, ...). Ties keep the earliest copy passed. A copy can be hours
// stale: the per-task cache of a task that is no longer Selected has no
// observer, so nothing refetches it, and mobile persists it across launches.
export function freshestCopy<T extends { updatedAt?: Date | string }>(
  copies: ReadonlyArray<T | undefined>,
): T | undefined {
  let best: T | undefined
  for (const c of copies) {
    if (c && (!best || writtenAt(c) > writtenAt(best))) best = c
  }
  return best
}

// The item's timer as the chip reads it: the freshest of the client's cached
// copies of the task (kept current by timer mutations and live sync) and the
// selection read, by `updatedAt` — every server timer write bumps it. On a
// tie a cached copy wins, since optimistic timer writes leave updatedAt alone.
export function jumpBackTimer(
  item: JumpBackItem,
  ...cached: ReadonlyArray<TimerCopy | undefined>
): Pick<Task, 'timerStartedAt' | 'timerAccumulatedSeconds'> {
  const copy = freshestCopy(cached)
  if (copy && writtenAt(copy) >= writtenAt(item)) {
    return {
      timerStartedAt: copy.timerStartedAt,
      timerAccumulatedSeconds: copy.timerAccumulatedSeconds,
    }
  }
  return {
    timerStartedAt: item.timerStartedAt ?? null,
    timerAccumulatedSeconds: item.timerAccumulatedSeconds ?? 0,
  }
}

// Selecting a task moves it to the head of the list.
export function pushRecent(ids: readonly string[], id: string): string[] {
  return [id, ...ids.filter((x) => x !== id)].slice(0, JUMP_BACK_DEPTH)
}

export function dropRecent(ids: readonly string[], id: string): string[] {
  return ids.filter((x) => x !== id)
}

// A completion takes a task out of Jump Back In — except a fixed repeating
// task, which stays so work can continue past the target. (A one-off's row is
// deleted by completion, so it drops out regardless.)
export function staysInJumpBackOnComplete(
  task: Pick<Task, 'timeframeType' | 'repeat'>,
): boolean {
  return task.timeframeType === 'fixed' && task.repeat !== 'No Repeat'
}

// Resolve the stored recent ids (newest first) to panel items, keeping their
// order. An id is skipped when its row is gone (deleted, one-off completed)
// or when the Top Tasks would hide the task (isVisibleInTopTasks) — Jump Back
// In never shows what Top Tasks hides. This runs when the list is read; the
// stored ids are left alone, so a hidden task comes back once it's visible.
export function resolveJumpBack(
  ids: readonly string[],
  rows: readonly Task[],
  today: Date,
  horizonDays: number,
  now: Date = new Date(),
): JumpBackItem[] {
  const byId = new Map(rows.map((t) => [t.id, t]))
  return ids.flatMap((id) => {
    const t = byId.get(id)
    if (!t || !isVisibleInTopTasks(t, today, horizonDays, now)) return []
    return [toJumpBackItem(t)]
  })
}

// Client mirror of resolveJumpBack for items already in the selection cache.
// The server filters on read, but the client builds the list optimistically
// (pushRecentItem on select) between polls, so a hidden task the user just
// left could flash in the panel. Each item whose task the client has cached
// is run through the same isVisibleInTopTasks rule; an item with no cached
// task is kept (the server already vetted it). Pass horizonDays = Infinity
// when the user's horizon isn't known yet, so the client never hides more
// than the server would.
export function filterJumpBackItems(
  items: readonly JumpBackItem[] | undefined,
  lookup: (id: string) => Task | undefined,
  today: Date,
  horizonDays: number,
  now: Date = new Date(),
): JumpBackItem[] {
  return (items ?? []).filter((i) => {
    const t = lookup(i.id)
    return !t || isVisibleInTopTasks(t, today, horizonDays, now)
  })
}

// What the panel shows: the recents minus the current Selected Task and minus
// anything already on the page (the Top Tasks rows), backfilled from deeper in
// the list so the panel never repeats a task the user can already see.
export function visibleJumpBack(
  items: readonly JumpBackItem[] | undefined,
  selectedTaskId: string | null | undefined,
  onPageIds: readonly string[] = [],
): JumpBackItem[] {
  const hidden = new Set(onPageIds)
  return (items ?? [])
    .filter((i) => i.id !== selectedTaskId && !hidden.has(i.id))
    .slice(0, JUMP_BACK_SHOWN)
}

// Optimistic mirror of a select on the client: move (or insert) the item to
// the head. `item` is only needed when the id isn't already in the list.
export function pushRecentItem(
  items: readonly JumpBackItem[] | undefined,
  id: string,
  item?: JumpBackItem,
): JumpBackItem[] {
  const list = items ?? []
  const found = list.find((i) => i.id === id) ?? item
  const rest = list.filter((i) => i.id !== id)
  return (found ? [found, ...rest] : rest).slice(0, JUMP_BACK_DEPTH)
}
