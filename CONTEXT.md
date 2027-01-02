# Do This Now

A single-user-per-account task app centered on "what should I do right now." Tasks are ranked; the app surfaces the most urgent one and tracks time spent on it.

## Language

**Selected Task**:
The one task the user has committed to focusing on right now, stored authoritatively per user (a `selectedTaskId` pointer) and shared across all their devices. At most one exists at a time; it may be absent (nothing selected). Any task is selectable regardless of rank, due date, or snooze state. Selecting a task starts its timer (for a Child, its Keeper's timer). A Selected Task may have its timer running or paused. It unselects on the explicit "Return" action (Esc on desktop), on deleting it, or on snoozing it while paused. Done in the Focus View — and Snooze there while its timer runs — instead flows selection straight to the next Top Task (a step Done that leaves only snoozed subtasks snoozes the task away, so it flows like any Done that leaves; one that keeps the task active stays) with its timer running, the next task chosen by the server *after* the change lands (so a repeating task that still ranks first is picked again); no next task → nothing selected, the clock carrying on as Between Time. Pausing never unselects and never flows — even when pausing a fixed task at its target auto-completes it (which advances a repeating task in place); the sole exception is a one-off task whose completion deletes the row, which clears the pointer automatically.
_Avoid_: active task, current task, focused task, running task

**Focus View**:
The Home page when a task is Selected — shows that one task in full (emoji, title, timer, chips, tickable subtasks, actions). Replaces the former standalone task-detail page. When no task is Selected, Home instead shows the Top Tasks.
_Avoid_: detail page, task page

**Timer**:
Per-task elapsed-time tracker. At most one timer row runs at a time; it belongs to the Selected Task or, for a Child, its Keeper. Selecting a task starts its (resolved) timer and pauses any other running timer, banking that one's elapsed time — unless the newly selected task resolves to the same Keeper row already running, in which case the timer flows through uninterrupted. Paused vs running is independent of whether the task is selected; unselecting (Return) pauses the task's timer and preserves its banked time so re-selecting resumes — and the clock carries on as Between Time. Pause is the only thing that stops the clock, and it holds until the user acts: a task action (including creating a task), Start or Resume. A tap, key press, navigation or coming back to the app never ends a Pause — see Between Time. Stopping a running fixed Timer at or past its target — by Pause, Return, or selecting another task (Jump Back In, Start) — auto-completes the task; Snooze, Delete and an Undo that re-selects never do.
_Avoid_: stopwatch, clock

**Between Time**:
The clock while nothing is Selected — time spent deciding what's next, captured instead of lost. Every task action keeps a clock running: after any action that changes task state — Done, Snooze, Wake, Delete, Return, an edit or subtask tick, an Undo, from a row or the Focus View — a clock runs: the Selected Task's (resolved) Timer if a task is Selected — resumed if paused — otherwise Between Time. That includes leaving a paused task, acting on a row while idle, editing or ticking a subtask of a paused Selected Task, and resuming a Between Time the user had paused (its bank kept): a task action means the user is back. Between Time never runs while a task is Selected, and a clock already running is left exactly as it is (no restart). Creating a task counts as a task action. Beyond task actions, a clock runs whenever the user is using the app (the clock keeper): when no clock runs and the user didn't pause it, any tap, key press, opening the app or coming back to it starts the right clock, and a running task Timer is never switched to another task except by an explicit Start. Opening a task's editor lends it the clock: its Timer runs without selecting it, taking all of Between Time. Leaving the editor gives the clock back, to Between Time (from 0) or to the paused Selected Task. A Pause — of a Timer or of Between Time — holds until the user acts (a task action, Start or Resume), on every device: while paused the keeper starts nothing and opening an editor lends nothing. Pause itself, its auto-complete at a fixed target, and Between Time's own controls never trigger the rule. Changes made through MCP / AI tools start no clock. Deleting the Selected Task moves the deleted task's banked time into Between Time too, so deletion never loses time; a Child's time stays on its Keeper. Between Time behaves like a Timer — pause/resume, ± adjust, Clear (discards it) — and paused Between Time keeps its bank. The next Select adds all of it to that task's (resolved) Timer, where it is ordinary task time: it credits Done Minutes and trains estimates like any other second. Past 5 minutes it raises a guard (on-screen banner + notification) asking whether to clear it. Shown as "Between tasks". Stored per user beside the Selected Task.
_Avoid_: gap timer, idle time, global timer, unassigned time

**Keeper / Child**:
A Child is a zero-timeframe task whose time is banked onto another task — its Keeper — so several Children can accrue into one Keeper's timer (e.g. Children "Finish book" under Keeper "Read"). Selecting a Child makes it the Selected Task while its Keeper's timer runs; selecting a sibling Child of the same Keeper moves selection without disturbing the running timer.
_Avoid_: timekeeper (the column name), parent, subtask (a Child is a full task, not a subtask)

**Top Tasks**:
The user's incomplete, non-snoozed, Counting tasks in ranked (priority) order — the suggestion surface and the Daily Target draw from the same window, so the app never suggests work that wouldn't move the bar. Once-due tasks additionally wait for their due date; overdue always shows. Days are the user's local calendar days: a task due today is today's work even before its due-time, so it shows and ranks ahead of every task due tomorrow or later (below anything already due now — overdue, due today without a time, or past its due-time). When no task is Selected, the Home page shows the top three as a decision surface. Arriving without momentum, choosing is deliberate: tapping a row only focuses it; an explicit "Start" commits, selecting the task and starting its timer. Done and Snooze act on a row without committing to it. With momentum, commitment flows: an explicit Done in the Focus View — or Snooze there while the timer runs — hands selection to the next Top Task automatically (auto-flow). The flowed task owns its time from that moment, even if the user then Returns. Undo of a flowed Done/Snooze reverses the whole thing: the original task comes back Selected and running, the flowed-to task paused with whatever it accrued.
_Avoid_: up next, the list

**Jump Back In**:
The user's three most recently Selected tasks other than the current Selected Task and any task already shown as a Top Tasks row (backfilled from further back), newest first, shown on Home (both the Focus View and the Top Tasks) so one tap resumes a task being juggled — selecting it and starting its timer, which pushes the task just left onto the top. Stored per user and shared across devices like the Selected Task. A Child appears as itself, not its Keeper. Jump Back In never shows a task the Top Tasks would hide (one shared rule: snoozed, all subtasks done or snoozed, not yet Counting, Once due before its due date); such a task stays in the stored history and reappears once it becomes visible again. A snoozed task is hidden only while the snooze lasts and comes back on its own when it ends — snoozing means "not now", not "forget it". A task leaves Jump Back In when it is deleted or completed — except a fixed repeating task, which stays through completion: a fixed task is ongoing work metered in chunks, so finishing one chunk (the overrun carried onto the next) doesn't mean the user is done working on it. Nothing ever appears there that wasn't Selected first.
_Avoid_: recent tasks, history (that's the completion log), queue, stack

**Lock Screen Timer**:
The phone's always-visible face of the Selected Task (an iOS Live Activity on the lock screen and Dynamic Island). It exists while a task is Selected or Between Time is non-zero — appearing, updating, and ending in step with selection and timer changes made on any device — and shows the Selected Task (a Child shows its own title over its Keeper's ticking timer) with elapsed time counting up beside the plan. Its main control pauses or resumes the Timer with the same meaning as in the app, including "pausing a fixed task at its target auto-completes it". While the Timer runs, a second control, Done, is the Focus View's Done: it completes the task (or its next step) and, when the task leaves, flows to the next Top Task with its Timer running, or to Between Time when there's none. Done is not drawn while paused (nothing is completed blind) or for a task whose Done the Timer can gate (a repeating Fixed task with a target, which finishes by pausing at its target). While paused it stays visible, dimmed, so the Timer can be resumed without unlocking; switching the Selected Task updates it in place. With nothing Selected it shows "Between tasks" over Between Time (no plan), its control pausing/resuming Between Time; Selecting a task updates it in place.
_Avoid_: widget (that's the in-app TimerWidget), notification, pill

**Counting**:
A task is Counting when its next due occurrence falls inside the target horizon window — the stretch of upcoming days the Daily Target averages over. Only Counting occurrences feed the Daily Target; a task due beyond the horizon contributes nothing to today's number.
_Avoid_: in range, active, relevant

**Surface**:
When a task may appear in the Top Tasks. The default is Counting-gated — every task waits until its due date enters the horizon (the short-lived "Anytime" level was retired 2026-07-22: on real data it was always either identical to Counting or wrongly showing non-counting work). The one per-task exception is **Once due**: the task additionally waits for its due date itself (calendar day only; a due-time never affects visibility). New tasks start Once due (one-off tasks also start with a strict deadline, repeating ones don't); both can be switched off per task, and existing tasks keep what they had. Visibility is the whole story: a gated task stays in the all-tasks list, keeps normal rank rules once surfaced, still credits done minutes when completed, and remains selectable/startable from anywhere per the Selected Task rules. A completion that reschedules a repeating task past its gate removes it from the Top Tasks immediately.
_Avoid_: anytime (retired), can do early (the retired boolean), blocked, locked, deferred, hidden task

**Rolling**:
A per-task repeat setting: the next occurrence is counted from the day the task is finished, not from its previous due date — the task's normal repeat rule applied as if its old due date were today (weekly → today + 7; Mon/Wed/Fri → the next matching weekday after today). Finishing early shortens the cycle the same way. Lateness is forgiven: a Rolling task never owes more than one overdue occurrence, and the Daily Target projects later occurrences from today. Only Fluid, repeating, non-Child tasks can be Rolling — a Fixed task's time is a habit owed every interval, which is the debt Rolling exists to forgive. Shown as "· rolling" after the repeat label. Use for spacing-style tasks ("call family weekly"); leave off for quota-style ones ("read 30 min/day").
_Avoid_: from completion, floating, reset, "rolls over" (for Fixed carryover, say "carries over")

**Except**:
A per-task list of date ranges (start to end, inclusive, by the user's calendar day; one day is a range whose start equals its end) during which a repeating task skips its occurrences — planning ahead for a vacation ("skip my workouts Jul 1–14"). Every "when's the next one?" answer (completion, Fixed catch-up, timer auto-complete, the Daily Target walkers, the ranking flags) steps over the ranges: an anchored task drops the occurrences inside and carries on with its schedule; a Rolling task resumes on the first day after the range the repeat rule allows. Saving a range that covers the task's current due date moves that due date forward the same way, so the occurrence never shows during the vacation and the Top Tasks rule stays unchanged. A skipped occurrence is not owed: it adds nothing to the Daily Target, so it is never missed and never costs a Won Day. Ranges apply only to repeats (one-off tasks store none, and the control is hidden); past ranges stay stored but drop out of the summary, which reads "· skips Jul 1–14" after the repeat label.
_Avoid_: exclusion, blackout, pause, vacation mode, skip dates

**Repeat Until**:
An optional end date on a repeating task: the last calendar day (the user's own day, like the due date) an occurrence may fall on. An occurrence ON that day still happens; once the next occurrence would land after it, completing the task ends the series — the row is removed exactly like a completed one-off, with its history row written as usual. Applies to every repeat type, Rolling included (its next occurrence is counted from today first, then checked). A Fixed catch-up that runs past the date credits only the occurrences that still exist, and the whole session — nothing carries over to an occurrence that won't come. The Daily Target never projects occurrences past it, and the last occurrence ranks like a one-off (it "won't come back"). Must be on or after the current due date; cleared when the task is set to No Repeat; off for new tasks. Shown as "until Mar 3" after the repeat label.
_Avoid_: end date (ambiguous with due date), expiry, last occurrence (that's the occurrence, not the date)

**Platform Idiom**:
A native mechanic (system alert, bottom sheet, haptic, pull-to-refresh, swipe, native modal) used on mobile where web uses a styled in-page equivalent. Idioms are parity, not drift: the mechanic may differ, but the copy, colors, sizes, and content inside it must match the web design. Keyboard-only affordances are not idioms — they are omitted on touch entirely.
_Avoid_: inconsistency, deviation (when describing an idiom), mobile-only feature

**Done Minutes**:
Today's completion-credited work: each completed task credits its planned time or its actual time, whichever is larger. Only completions count — a running Timer contributes nothing to the Progress Bar, readouts, or projections until its task is done.
_Avoid_: elapsed, time worked, in-flight time

**Daily Target**:
The minutes of work the day asks for. It is the Progress Bar's max — displayed unchanged regardless of Lives — and the line at which the day is won. It is derived, never set directly: upcoming due work (overdue included) over a rolling window (user-tunable, 14 days by default), split across the window's days in proportion to each day's Time Available — so a short day asks for less than an even share, often much less than its own time, and a long day asks for more; with every day the same, it is the plain average. Capped so it never exceeds the day's Time Available unless recurring load alone demands more (that load scaled by the same share). A day with no Time Available asks for nothing, so it is won, and anything done on it banks as Lives. Work done past a short day's target banks as Lives too.
_Avoid_: todo, goal, quota, lives target

**Sleep / Waking Day**:
Sleep is the user-set part of the day spent asleep, a bedtime and a wake-up time (00:00–08:30 by default); the Waking Day is everything else, wake-up to bedtime (stored as `workday_start_min` / `workday_end_min`). Pacing spreads the Daily Target across the Waking Day, the Morning Brief fires at wake-up, and the streak-at-risk alert counts down to bedtime. Bedtime is midnight at the latest. Minutes done while "asleep" still count.
_Avoid_: workday (the old name), business hours, working hours

**Time Available**:
How much of each weekday's Waking Day is free for tasks — seven durations, Mon–Sun, from 0 to the Waking Day, in half-hour steps (all of the Waking Day by default). It's an amount, not a window: it says how much time a day has, not when. The Daily Target splits work across days by it; pacing still runs across the whole Waking Day. At least one day of the week must have some.
_Avoid_: capacity, free time (in UI copy), work hours, schedule

**Won Day**:
A day whose done minutes plus Lives reached the Daily Target by day's end. A win banks the surplus as Lives and extends the Streak; anything short is a lost day.
_Avoid_: hit target, target met, completed day

**Streak**:
The count of consecutive Won Days. It shows yesterday's count until the moment today is won, then ticks up immediately; a lost day resets it to 0 — Lives are the only mercy mechanic.
_Avoid_: chain, run

**Progress Bar**:
The bar tracking today's minutes toward the Daily Target. Done minutes fill from the start; banked Lives extend the fill beyond them in a distinct color, so cushion is visible but never mistaken for work. A full bar (done + Lives) always means the day is won, and the bar is never shown full before then.
_Avoid_: streak bar

**Pacing Tick**:
The marker on the Progress Bar showing where done minutes alone should be by now, pacing linearly across the Waking Day toward the Daily Target — never past it. Ahead/behind compares done minutes to the Pacing Tick; Lives never count as pace, so Lives-colored fill may sit beyond the tick while the label still reads behind.
_Avoid_: should-be marker, schedule marker

**Lives**:
Surplus minutes banked by finishing past a won day's Daily Target. They extend today's fill on the Progress Bar, shrinking the real work left to win today without changing the displayed Daily Target. The bank is deliberately uncapped: a bank exceeding the Daily Target wins the day outright — banked rest days are a feature. A lost day forfeits the entire bank and the day's done minutes carry nothing forward — a played bank does not survive a loss.
_Avoid_: hearts, cushion, credit

**Stuck**:
A task whose current occurrence has been snoozed far more often than the user usually snoozes a task before finishing it: at least twice their typical snoozes before done (the Stats median), and never below 3. The Zz chip turns amber wherever the task is listed, and the Focus View shows one line, "Snoozed 6× · usually 1×", with three ways out: Break it down (the editor opens on a fresh subtask), Move it (the editor opens on the due date) and Drop it (Delete, with Undo). Dismissing the line hides it for that occurrence on that device; a completion resets the count, so the next occurrence starts fresh. The MCP `what_to_do_now` tool marks such tasks `stuck: true`.
_Avoid_: blocked, procrastinated, overdue (a Stuck task need not be overdue)

**Goal**:
One of the few things the user wants their time to go toward, named by the user. It exists to answer "is my time going where I want?" in the weekly review, and never changes how tasks rank. A task links to at most one Goal. The link belongs to the task, so a repeating task keeps it across occurrences, and past time follows the task's current link. A Goal is never deleted, only archived: it leaves the choices, while its tasks stay linked and its past time keeps its name. Claude proposes links and the user approves them; sorting tasks by hand is possible but never required. Goals are named, renamed and archived on the Goals page, which shows each one's time over the last 90 days.
_Avoid_: tag, label, category, project, target (that's the Daily Target)

**Upkeep**:
What a task is when it's necessary but serves no Goal (chores, admin). A deliberate choice, so it is not the same as Unclassified.
_Avoid_: maintenance, other, no goal, chore

**Unclassified**:
A task nobody has linked to a Goal or marked as Upkeep yet. It says nothing about the task's worth; its time is reported on its own so the review can tell "not goal work" from "not decided".
_Avoid_: none, other, untagged, upkeep

**Subtask**:
A step within a task. Seen and worked through in the Focus View — the Tasks list shows only a done/total count, never the subtasks themselves. There is no freeform notes field on a task; subtasks are the only sub-detail. Snoozing a subtask puts off that one step, not the task: it never adds to the task's snooze count (the "Zz N" chip and "typical snoozes before done"), which counts only snoozes of the whole task. When the last actionable step is done or snoozed while the rest are snoozed, the task itself is snoozed away and leaves the Focus View, flowing to the next Top Task as a whole-task Snooze or Done would — but it still adds nothing to the snooze count, since the user never put off the task itself.
_Avoid_: step, checklist item, note

**Quick Due Picker**:
The calendar a task's due date opens wherever it is shown — task rows (Tasks page, the Top Tasks) and the Focus View's due chip, on web and iOS; never on History, whose rows are completed snapshots. A popover anchored to the date on desktop web, a bottom sheet at phone width and in the app (a Platform Idiom). It shows the current due ("Wed, Dec 23 · 3 days ago"), four chips (Today, Tomorrow, +1 wk, Next Mon — the one matching the due drawn filled), and a Sun–Sat month grid, under a Date | Time switch. The Time tab offers No time and half-hour slots from 8:00 AM to 11:30 PM (an off-grid due-time is slotted in), and its label shows the current time ("Time · 4:00 PM"). One tap on a chip, a day or a time saves and closes — no Save button — then "Moved to Mon Dec 28" or "Due today at 5:00 PM" / "Time cleared", with Undo. A date pick keeps the due-time; a time pick keeps the date; everything else stays. It is an ordinary edit: a task action under the clock rule (Between Time), undone like any edit. A day inside an Except range lands where the range sends it, and the toast names that day; a repeating task can't move past its Repeat Until (the toast says why). Opening it never focuses, selects or starts the task. On desktop ←/→ move a day, ↑/↓ a week (a slot and a row on the Time tab), t switches tabs, ↵ saves, Esc closes — while it's open no page shortcut fires.
_Avoid_: date popover, reschedule, due editor
