// Stuck-task nudge (docs/feature-ideas-2026-12.md, idea 2). A task is Stuck
// when the current occurrence has been snoozed far more than the user
// usually snoozes a task before finishing it. `snoozeCount` counts only
// whole-task snoozes of the current occurrence (CONTEXT.md "Subtask"); the
// baseline is the median snoozes-before-done over the user's history (the
// same figure Stats shows as "typical snoozes before done").
//
// The nudge is relative to the user: someone who snoozes a lot as a habit has
// a high median and gets nudged later. It never fires below
// STUCK_MIN_SNOOZES, so a user with no history (or a median of 0) is nudged
// at the third snooze.
import type { Task } from './types'

export const STUCK_MIN_SNOOZES = 3
export const STUCK_MULTIPLIER = 2

export function stuckThreshold(typical: number | null | undefined): number {
  const base = typeof typical === 'number' && typical > 0 ? typical : 0
  return Math.max(STUCK_MIN_SNOOZES, Math.ceil(base * STUCK_MULTIPLIER))
}

export function isStuck(
  task: Pick<Task, 'snoozeCount'>,
  typical: number | null | undefined,
): boolean {
  return (task.snoozeCount ?? 0) >= stuckThreshold(typical)
}

// One dismissal per occurrence: a dismissed nudge stays away for this due
// date and comes back for the next occurrence if it gets stuck again.
export const stuckDismissKey = (task: Pick<Task, 'id' | 'due'>): string =>
  `${task.id}@${task.due}`

// "Snoozed 6× · usually 1×" — the typical half is left out when unknown.
export function formatStuck(
  count: number,
  typical: number | null | undefined,
): string {
  const head = `Snoozed ${count}×`
  if (typeof typical !== 'number') return head
  const t = Number.isInteger(typical) ? String(typical) : typical.toFixed(1)
  return `${head} · usually ${t}×`
}

// ── Dismissals ──────────────────────────────────────────────────────────
// Per device, like the undo stack: dismissing the nudge on the phone doesn't
// hide it on the web. Each platform loads the saved list once and hands in a
// writer (localStorage on web, AsyncStorage on mobile).
const MAX_DISMISSALS = 100
let dismissed: string[] = []
let save: ((raw: string) => void) | null = null
const listeners = new Set<() => void>()

export function initStuckDismissals(
  raw: string | null,
  writer: (raw: string) => void,
): void {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : []
    dismissed = Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === 'string')
      : []
  } catch {
    dismissed = []
  }
  save = writer
  listeners.forEach((l) => l())
}

export function dismissStuck(key: string): void {
  if (dismissed.includes(key)) return
  dismissed = [...dismissed, key].slice(-MAX_DISMISSALS)
  save?.(JSON.stringify(dismissed))
  listeners.forEach((l) => l())
}

export const isStuckDismissed = (key: string): boolean =>
  dismissed.includes(key)

export function subscribeStuckDismissals(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
