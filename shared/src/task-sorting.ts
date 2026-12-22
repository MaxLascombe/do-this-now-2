import type { Task, SubTask } from './types'
import { newSafeDate, newSafeDateTime, nextOccurrence } from './helpers'
import { currentTimerSeconds } from './timer-utils'

const subtaskIsSnoozed = (s: SubTask, now: Date = new Date()) =>
  !!s.snooze && new Date(s.snooze) >= now

// A subtask is "actionable" iff it isn't done AND isn't currently snoozed.
// completeTask + snoozeTask both reach for "the next actionable subtask";
// hoisted here so the predicate has one source of truth and is unit-testable
// without a DB.
export function isActionableSubtask(s: SubTask, now: Date): boolean {
  if (s.done) return false
  if (!s.snooze) return true
  return new Date(s.snooze) < now
}

// Returns the next subtask the user should action: prefer one that's
// actionable; fall back to the first not-done one (e.g. all remaining are
// snoozed but we still want to advance something). Undefined if all done.
export function findNextActionableSubtask(
  subtasks: SubTask[],
  now: Date,
): SubTask | undefined {
  return (
    subtasks.find((s) => isActionableSubtask(s, now)) ??
    subtasks.find((s) => !s.done)
  )
}

// "Will clicking Complete on this task actually finish the whole task?"
// — true if no subtasks or at most one undone subtask remains. Used by
// the optimistic-update layer to decide between hiding the row (whole
// task done) vs flipping one subtask to done in-place (task continues).
export function willCompletingFinishTheTask(task: Task): boolean {
  if (task.subtasks.length === 0) return true
  const undoneCount = task.subtasks.filter((s) => !s.done).length
  return undoneCount <= 1
}

// "Will clicking Snooze on this task remove it from the active list?"
// — yes if allSubtasks is set, if there are no subtasks, or if every
// subtask is already done (server snoozes the whole task in those cases).
// No otherwise — the server snoozes a single subtask and the task stays
// in the list.
export function willSnoozingRemoveTask(
  task: Task,
  allSubtasks: boolean,
): boolean {
  if (allSubtasks) return true
  if (task.subtasks.length === 0) return true
  return !task.subtasks.some((s) => !s.done)
}

export const isSnoozed = (t: Task, now: Date = new Date()): boolean => {
  if (t.snooze && new Date(t.snooze) >= now) return true
  if (
    t.subtasks.length > 0 &&
    !t.subtasks.some((s) => !s.done && !subtaskIsSnoozed(s, now))
  )
    return true
  return false
}

// The one surviving per-task exception (CONTEXT.md "Surface"): Once-due
// tasks wait for their due date. Legacy encodings both mean it: the old
// canDoEarly=false boolean and the surface='due' enum value.
export const waitsForDue = (t: Task): boolean =>
  t.surface === 'due' || t.canDoEarly === false

// Whether the task surfaces in the Top Tasks (CONTEXT.md "Top Tasks"):
// counting-gated BY DEFAULT — a task appears only once its due date is
// inside the target horizon, i.e. once it is Counting toward the Daily
// Target ('anytime' rows behave identically; the level was retired
// 2026-07-22 after proving either redundant or wrong on every real task).
// Once-due tasks additionally wait for the due date itself. Calendar days
// only — a due-time never affects visibility; overdue always shows.
export const showsInTopTasks = (
  t: Task,
  today: Date,
  horizonDays = 14,
): boolean => {
  if (waitsForDue(t)) return newSafeDate(t.due) <= today
  // An unbounded horizon (a client that hasn't loaded the setting yet)
  // gates nothing — date math on Infinity would be an Invalid Date.
  if (!Number.isFinite(horizonDays)) return true
  const horizonEdge = new Date(today)
  horizonEdge.setDate(horizonEdge.getDate() + horizonDays)
  return newSafeDate(t.due) <= horizonEdge
}

// The single Top Tasks visibility rule (CONTEXT.md "Top Tasks"): every
// reason a task is kept off the Top Tasks list, in one place, so other
// surfaces that must never show what Top Tasks hides (Jump Back In) apply
// exactly the same rules. A task is hidden when it is:
//   - snoozed (task-level snooze still in the future), or
//   - has subtasks and none is actionable (all done or snoozed), or
//   - gated by its Surface: not yet Counting (due beyond the horizon), or
//     Once due and its due date hasn't arrived yet. Overdue always shows.
// Completion needs no rule of its own: a one-off's row is deleted and a
// repeating task is rescheduled, so the gate above decides when it returns.
//
// The server's top query applies only the Surface gate (showsInTopTasks)
// and leaves snoozed rows in so the client can wake one optimistically;
// the Home lists drop them with isSnoozed. This is the composition of both.
export const isVisibleInTopTasks = (
  t: Task,
  today: Date,
  horizonDays = 14,
  now: Date = new Date(),
): boolean => !isSnoozed(t, now) && showsInTopTasks(t, today, horizonDays)

// A task with a due-time is only "actionable" once the local wall-clock
// has passed that time. Without a due-time, plain calendar comparison.
const dueOrPastDue = (t: Task, today: Date, now: Date): boolean => {
  const dueDate = newSafeDate(t.due)
  if (dueDate > today) return false
  if (dueDate < today) return true
  // Due today: if a time is set, it counts as past only once the time has
  // passed — so a 7pm task at 3pm shouldn't show as "due now".
  if (t.dueTime) return newSafeDateTime(t.due, t.dueTime) <= now
  return true
}

// Calendar-day test, ignoring any due-time: the task's due date is today or
// earlier. A task due today counts as today for both visibility
// (showsInTopTasks) and ranking, even before its due-time arrives
// (CONTEXT.md "Top Tasks"), so it always ranks ahead of tomorrow's work.
export const dueOnOrBeforeToday = (t: Task, today: Date): boolean =>
  newSafeDate(t.due) <= today

// True iff the task has a due-time AND the local datetime has passed.
// This is what bubbles a 4am morning routine to the top of the list once
// 4am hits — even above other past-due tasks that don't carry a time.
export const dueTimeHasPassed = (t: Task, now: Date): boolean =>
  !!t.dueTime && newSafeDateTime(t.due, t.dueTime) <= now

// Predicted duration (timeFrame, minutes) under which a task counts as a
// "quick win" — cheap enough that knocking it out early is worth it.
export const QUICK_WIN_MINUTES = 5

// True iff the task's predicted duration is known and under
// QUICK_WIN_MINUTES. timeFrame 0 means "no estimate" (or a timekeeper
// child whose time is tracked elsewhere) — that's unknown, not quick.
export const isQuickWin = (t: Task): boolean =>
  t.timeFrame > 0 && t.timeFrame < QUICK_WIN_MINUTES

export const sortTasks = (
  tasks: Task[],
  today: Date,
  now: Date = new Date(),
): void => {
  const tmrw = new Date(today)
  tmrw.setDate(tmrw.getDate() + 1)
  const in2Days = new Date(today)
  in2Days.setDate(in2Days.getDate() + 2)

  const sortFlags: Array<(t: Task) => boolean> = [
    // not snoozed (true = higher priority)
    (t) => !isSnoozed(t),

    // due-time set AND local wall-clock has passed it — ranks above
    // generic past-due so timed tasks (morning/evening routines) jump
    // to the top of the list once their moment arrives.
    (t) => dueTimeHasPassed(t, now),

    // due today or past due
    (t) => dueOrPastDue(t, today, now),

    // due today by calendar day, even if its due-time is still ahead. A
    // 6pm task at 2pm isn't "due now" (flag above), but it still belongs
    // to today: it ranks below everything due now and above every task
    // due tomorrow or later. Without this tier, a later-today task shared
    // the not-yet-due tier with future tasks, where the timer and
    // quick-win flags below could lift a tomorrow task over it.
    (t) => dueOnOrBeforeToday(t, today),

    // strict deadline and due today or past due
    (t) => dueOrPastDue(t, today, now) && t.strictDeadline,

    // has a current timer value — running or paused, any time already
    // logged. You've already invested effort here, so resuming/finishing
    // it outranks an equally-due task you haven't touched yet. This is
    // NOT gated on dueOrPastDue: it also lets an in-progress can-do-early
    // task rise above an untouched one in that same not-yet-due tier.
    // But it's ungated the OTHER way too — it only ever breaks ties
    // within a tier already fixed by the flags above it, so it can't let
    // a not-yet-due task with logged time jump ahead of a due-today task
    // (flag #3 already decided that), and a due-time alarm or a strict
    // deadline (flags #2–#4) still outranks "I started a timer on this
    // once."
    (t) => currentTimerSeconds(t, now) > 0,

    // quick win — predicted duration under QUICK_WIN_MINUTES. Grab the
    // cheap ones early. Same placement logic as the timer flag: it only
    // reorders within a tier already set above (never pulls a
    // not-yet-due task over a due one, never beats a due-time alarm or a
    // strict deadline), and it sits just below the timer flag so a task
    // you're already partway through still wins over starting a new one.
    // Ahead of the recurrence heuristics: a 3-minute task is worth doing
    // first even if it'll be back tomorrow.
    (t) => isQuickWin(t),

    // completing this task means it won't come back for at least 2 days
    (t) => {
      if (!dueOrPastDue(t, today, now)) return false
      const next = nextOccurrence(t, today)
      return next === undefined || next >= in2Days
    },

    // completing this task means it won't come back today
    (t) => {
      if (!dueOrPastDue(t, today, now)) return false
      const next = nextOccurrence(t, today)
      return next === undefined || next >= tmrw
    },
  ]

  tasks.sort((a, b) => {
    for (const flag of sortFlags) {
      const fa = flag(a)
      const fb = flag(b)
      if (fa && !fb) return -1
      if (fb && !fa) return 1
    }

    // sort by due date
    const diff = newSafeDate(a.due).getTime() - newSafeDate(b.due).getTime()
    if (diff !== 0) return diff

    // same calendar date: if either has a dueTime, sort by full datetime
    // ascending. Earlier-overdue (e.g. 4am morning routine) ranks above
    // later (e.g. 6am stretch). A task without a dueTime sorts before a
    // task with one on the same date (treat it as 00:00).
    if (a.dueTime || b.dueTime) {
      const aMs = newSafeDateTime(a.due, a.dueTime ?? '00:00').getTime()
      const bMs = newSafeDateTime(b.due, b.dueTime ?? '00:00').getTime()
      if (aMs !== bMs) return aMs - bMs
    }

    // sort by time frame (0 = no estimate, goes last)
    if (a.timeFrame !== b.timeFrame) {
      if (a.timeFrame === 0) return 1
      if (b.timeFrame === 0) return -1
      return a.timeFrame - b.timeFrame
    }

    return 0
  })
}

// ── Tasks page sort modes ──────────────────────────────────────────────
// The Tasks page offers three orderings. Labels live here so web and
// mobile print the same words (ADR-0005). Order is the menu order and the
// order the web `o` shortcut cycles through.
export type TaskSort = 'CHRON' | 'TOP' | 'TIME'

export const TASK_SORTS: ReadonlyArray<{ key: TaskSort; label: string }> = [
  { key: 'CHRON', label: 'By date' },
  { key: 'TOP', label: 'By priority' },
  { key: 'TIME', label: 'By time spent' },
]

export const DEFAULT_TASK_SORT: TaskSort = 'CHRON'

export const taskSortLabel = (s: TaskSort): string =>
  TASK_SORTS.find((o) => o.key === s)?.label ?? TASK_SORTS[0].label

// The persisted choice ('dtn.tasks.sort') comes back from storage as
// whatever was written — 'CHRON'/'TOP' from before TIME existed, or junk.
// Known values pass through; anything else falls back to the default.
export const parseTaskSort = (raw: unknown): TaskSort =>
  TASK_SORTS.some((o) => o.key === raw) ? (raw as TaskSort) : DEFAULT_TASK_SORT

// Next mode in menu order, wrapping — the web `o` shortcut.
export const nextTaskSort = (s: TaskSort): TaskSort => {
  const i = TASK_SORTS.findIndex((o) => o.key === s)
  return TASK_SORTS[(i + 1) % TASK_SORTS.length].key
}

// "By time spent": the task's current Timer value — banked
// timerAccumulatedSeconds plus the live run when its timer is running
// (currentTimerSeconds, the same figure the Focus View shows). A Child's
// time is banked on its Keeper, so a Child reads as its own (usually zero)
// timer and the Keeper carries the time.
//
// Highest first. Ties (including every untouched task at zero, which all
// sink to the bottom) fall back to due date, then title, so the order is
// stable and the zero-time tail reads like the date view.
export const compareByTimeSpent =
  (now: Date) =>
  (a: Task, b: Task): number => {
    const diff = currentTimerSeconds(b, now) - currentTimerSeconds(a, now)
    if (diff !== 0) return diff
    const due = newSafeDate(a.due).getTime() - newSafeDate(b.due).getTime()
    if (due !== 0) return due
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
  }

export const sortByTimeSpent = (
  tasks: Task[],
  now: Date = new Date(),
): void => {
  tasks.sort(compareByTimeSpent(now))
}
