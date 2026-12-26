# Feature ideas — 2026-12

Ten ideas from a read of the whole codebase (CONTEXT.md, ARCHITECTURE.md, the
ADRs, `docs/`, `shared/src`, `web/src`, `mobile/`) and the last ~50 commits.
Every item in the 2026-07-21 feature plan has shipped (notifications, Day
Recap, Undo, Win Moment, Live Sync, auto-flow, offline, Focus Pulse, Runaway
Guard, Morning Brief), so none of these repeats it. None of them goes back
into the lanes that plan rejected either (quick capture / ⌘K, search, tag
filters, home-screen widget, week-ahead planning, drift chip).

What I filtered for: **one thing to do now, low friction, honest tracking.**
Most ideas use data the app already collects but doesn't use yet: the
`history` snapshots with `actualSeconds`, `task_events`, `snoozeCount`, timer
totals and Between Time.

Ranked by value-to-effort, best first.

| # | Idea | Size |
| - | ---- | ---- |
| 1 | The lent clock on the mobile editor | S |
| 2 | Stuck-task nudge | S |
| 3 | Skip to today | S–M |
| 4 | Fits-the-gap ranking | S |
| 5 | Snooze until tomorrow | S |
| 6 | The task's record in the editor | S–M |
| 7 | Claude can line up a task and break it into steps | M |
| 8 | Done from the Lock Screen | M |
| 9 | Learned estimates for one-off tasks | M |
| 10 | Deciding Time: keep the record of Between Time | M |

---

## 1. The lent clock on the mobile editor

**Pitch:** the phone's task editor shows the Timer that is running while you
edit, as the web editor already does.

**Why**
- ADR-0009 ("a clock runs while you use the app"): opening a task's editor
  *lends it the clock* (`user_state.lent_task_id`). Its Timer runs without the
  task being Selected and takes all of Between Time.
- The web editor shows that Timer: `web/src/routes/tasks.$id.edit.tsx`
  (lines ~139–148) renders `<TimerWidget task={timerTask} … compact />`.
- `mobile/app/tasks/[id]/edit.tsx` renders no TimerWidget. The mobile
  `ClockKeeper` (`mobile/components/ClockKeeper.tsx`) still lends the clock
  through `useClockKeeper(path)`. So on the phone, time quietly builds up on a
  task the user can't see, pause or adjust. That breaks honest tracking, and
  ADR-0005 (mobile parity) treats it as a defect.

**For the user:** editing a task on the phone shows the same compact Timer as
on the web, with pause, ± adjust and the Runaway banner. The Between Time the
task took becomes visible instead of vanishing.

**Implementation**
- `mobile/app/tasks/[id]/edit.tsx`: work out `timerTask` the way the web route
  does (the task, or its Keeper for a Child) and render
  `mobile/components/TimerWidget.tsx` above `TaskForm` with `compact` and
  `actionId={id}`. The mobile widget already takes both props, so this is
  wiring only.
- No migration and no server change. Web is unchanged and MCP isn't affected.
  The Live Activity already mirrors the lent clock (ADR-0006).

**Size:** S. **Risks:** keyboard avoidance on small phones, since the widget
pushes the form down. The compact layout should match web at phone width
(ADR-0005).

---

## 2. Stuck-task nudge

**Pitch:** when a task has been snoozed far more than you usually snooze, the
app says so once and offers three ways out: break it down, move it, or drop
it.

**Why**
- The snooze-counting work (#440, #466, #470) gives every task an honest
  `snoozeCount` for its current occurrence (`shared/src/schema.ts`). The count
  covers whole-task snoozes only and resets on completion. The work also gives
  a per-user baseline, `medianSnoozesBeforeDone`
  (`web/src/server/lib/snooze-stats.ts`, returned by `getStats`).
- Today both are only displayed: the `Zz N` chip
  (`web/src/components/TaskRow.tsx:280`) and a number on Stats. Nothing acts
  on them.
- A snooze always lasts one hour (`shared/src/task-transitions.ts:310`,
  `snoozeManyTasks` in `web/src/server/lib/actions.ts`). So a task that is
  being avoided comes back to the top every hour and is snoozed again. That is
  churn in the daily loop: the user picks, snoozes, and repeats.

**For the user:** past a threshold (for example `max(3, 2 × typical)`
snoozes on this occurrence), the Focus View and the task's Top Tasks row show
one line: *"Snoozed 6× today — usually 1. Break it down · Move it · Drop it."*
- **Break it down** opens the editor with the subtask field focused. The first
  step becomes what the Focus View shows.
- **Move it** opens the due-date picker. Moving the date is honest: the task
  stops counting toward today.
- **Drop it** is Delete with Undo, and it's logged as abandonment.

The line appears once per occurrence and goes away for that occurrence when
dismissed.

**Implementation**
- `shared/src/stuck.ts` (new): `isStuck(task, typical)` as a pure, tested
  predicate.
- The baseline is needed outside Stats. Either add `typicalSnoozes` to the
  progress-today payload (`web/src/server/lib/progress.ts`, which is cheap
  because the history rows are already loaded there for done minutes), or
  give it a small endpoint. The first avoids a new layer-1-to-6 trip.
- Web: `routes/index.tsx` (Focus View) and `components/TaskRow.tsx`. Mobile:
  `app/(tabs)/index.tsx` and `components/TaskRow.tsx`, copy identical.
- MCP: `summarizeTask` in `web/src/server/mcp/tools.ts` adds `stuck: true`,
  so Claude can raise it ("you've put off the tax return six times; want me to
  break it into steps?"). That pairs with idea 7.
- Dismissal can be per-device local storage. No migration.

**Size:** S. **Risks:** tuning the threshold. A user who snoozes as a
habit has a high median, which is fine because the nudge is relative to them.
The copy has to stay matter-of-fact, not scolding.

---

## 3. Skip to today

**Pitch:** an overdue repeating task can drop the occurrences you missed in
one honest, logged step, instead of making you "complete" them or carrying
them in the Daily Target.

**Why**
- ADR-0008: anchored repeats mean *"being behind stayed behind."*
  `nextDueDate` (`shared/src/helpers.ts:85`) steps one interval from the *old*
  due date. A daily task left for 10 days needs 10 Dones to become current.
- `calculateTodoForDays` (`web/src/server/lib/progress-math.ts`) walks from
  the old due date and adds every missed occurrence to the Daily Target. One
  unplanned absence (illness, travel without an Except range) inflates the
  target for two weeks and sets up lost days.
- Rolling (ADR-0008) forgives lateness only for Fluid tasks that opted in.
  Except (#459) covers *planned* absences only. Nothing covers an absence
  that has already happened.
- The Day Recap (`components/RecapCard.tsx`, `getProgressRecap`) already greets
  the user after an absence, which is the natural place to offer this.

**For the user:** in the row menu (web and mobile), and on the Recap card
when any anchored task is more than one interval overdue: **"Skip to today ·
3 missed."** The due date jumps to the first occurrence on or after today, Except and
Repeat until still apply. The missed occurrences leave the Daily Target. They
are recorded as *skipped*, not done: they credit no Done Minutes and never
win a day.

**Implementation**
- `shared/src/helpers.ts`: `skipToToday(task, today)`, which walks
  `nextAnchoredOccurrence` until it reaches today or later and returns the new
  due date and the number skipped. Pure and tested.
- `web/src/server/lib/actions.ts`: `skipMissed(userId, id, tz)` in a
  transaction. It updates `due`, inserts `task_events` rows of kind
  `'skipped'`, and calls `settleClockTx` (it's a task action).
- **Migration:** add `'skipped'` to `task_event_kind`. Stats can then report
  "skipped" next to "abandoned" (`web/src/server/lib/stats.ts`).
- All six layers (ARCHITECTURE.md). Optimistic update in `shared/src/queries.ts`,
  plus an Undo entry (`shared/src/undo.ts`).
- MCP: `skip_missed` tool, or a `skipMissed: true` flag on `update_task`.
- Fixed tasks: skipped chunks lose their carryover. Decide this explicitly.
  The simplest rule is to keep `timerAccumulatedSeconds` as it is.

**Size:** S–M. **Risks:** it must not become a way to wipe debt
dishonestly. Logging it, showing it on Stats and never crediting it keeps it
honest. Rolling tasks don't need it, so hide the action for them.

---

## 4. Fits-the-gap ranking

**Pitch:** when a timed task is coming up soon, rank the tasks that fit in the
gap before it ahead of the ones that don't.

**Why**
- Due-times already drive ranking: `dueTimeHasPassed`, `dueOrPastDue`, and the
  later-today flag from #457 (`shared/src/task-sorting.ts`). The app knows
  that "Pick up kids 15:30" is coming.
- The quick-win flag (`isQuickWin`, `QUICK_WIN_MINUTES = 5`, commit cdeb75b)
  showed that a duration-aware tiebreak works. But it's a fixed cutoff, and the
  real constraint is the time left before the next commitment.
- Today, 20 minutes before a timed task, the top task can be a 90-minute
  fluid task. The user either starts it and gets interrupted, so the Runaway
  and Between Time numbers get messy, or skips past it, which is a decision
  the app was supposed to make.

**For the user:** nothing to set up. When a task with a due-time later today
is coming up within, say, 2 hours, tasks whose *remaining* time fits in the gap
(`timeFrame − currentTimerSeconds`) rank ahead of tasks that don't, within the
same urgency tier. The Top Tasks row can show a small "fits before 15:30" chip.
The urgency tiers still decide first: overdue, strict and due-time-passed stay
on top.

**Implementation**
- `shared/src/task-sorting.ts`: a `nextBoundary(tasks, now)` helper and a
  `fitsGap` flag placed next to the quick-win flag (below the timer flag,
  following the same "only reorders within a tier" reasoning as the comments
  there). `sortTasks` gets the boundary from the same task list.
- The sort runs on both server (`listTopTasks`, and the server-side auto-flow
  in ADR-0009) and client, so the auto-flow picks a task that fits. Tests sit
  next to `later-today-ranking.test.ts`.
- Chip: `TaskRow` on web and mobile. No migration. MCP gets the new order in
  `what_to_do_now` for free.

**Size:** S. **Risks:** ranking churn as the boundary gets closer, which can
reorder the top three while the user is looking at them. Use a stable window,
for example only when the boundary is ≤ 2h away, and recompute only on the
existing poll. Children (`timeFrame 0`) count as "unknown", not "fits".

---

## 5. Snooze until tomorrow

**Pitch:** besides the one-hour Snooze, a second choice snoozes a task until
the start of tomorrow's Workday.

**Why**
- Every snooze lasts exactly one hour: `snoozeTaskTransition`
  (`shared/src/task-transitions.ts:310`), `snoozeManyTasks`, and the MCP
  `snooze_task` description ("for one hour").
- "Not today" is the most common real meaning of putting something off late in
  the day. Today it costs one snooze an hour until bedtime, and each one adds
  to `snoozeCount` (#466), so the honest count gets inflated by the app's own
  limit.
- The Workday start is already stored (`user_settings.workday_start_min`), and
  the Morning Brief notification already uses it (`mobile/lib/notifications.ts`).

**For the user:** long-press Snooze on mobile (a Platform Idiom) or `⇧Z` on
web for "Snooze until tomorrow 08:30". It counts as **one** snooze. The due
date doesn't change, so an overdue task stays overdue and the Daily Target
stays honest. It's still "not now", not a reschedule. If the Focus View timer
was running, it flows to the next task exactly as Snooze does.

**Implementation**
- `snoozeTaskTransition(task, allSubtasks, now, until?)`: an optional `until`.
  The server works out "next Workday start" from the settings and tz offset,
  and caps it, for example at 36h.
- Server-fn, REST route and `ApiClient` get an optional `until: 'workday'`
  field. `useSnoozeTask` passes it, and the optimistic path is unchanged
  because the task is removed from the list either way.
- Undo already covers Snooze. The snooze-wake notification picks up the new
  time automatically.
- MCP: `snooze_task` gets `until?: 'hour' | 'tomorrow'`.
- No migration (`snooze` is already a free timestamp).

**Size:** S. **Risks:** a long snooze can become a hiding place. Idea 2
counts it too, and Jump Back In already brings snoozed tasks back when the
snooze ends (#463). Keep it to two choices: no date picker, because that's
what moving the due date is for.

---

## 6. The task's record in the editor

**Pitch:** the editor shows one honest line of history for the task: *done
23× · usually 18 min · on time 70% · snoozed 1.2× before done.*

**Why**
- `history` keeps a full `taskSnapshot` and `actualSeconds` for every
  completion, with `task_id` (SET NULL on delete). `task_events` records
  snoozes and deletes by `task_id`. **All of it is aggregated across all
  tasks only** (`web/src/server/lib/stats.ts`). Nothing anywhere answers
  "how am I doing on *this* task?"
- ADR-0002 rules out a detail page. The edit route is the one place a single
  task is looked at in full, and it's where planned time, repeat and surface
  get decided. Those are exactly the decisions this data should inform: "I
  planned 10 min, it takes 18" leads to adjusting `timeFrame`, and "on time
  30%" leads to a different due-time or Rolling.
- Fluid tasks self-tune (EMA in `task-transitions.ts`). Fixed and one-off
  tasks don't, so the user has to decide, and has no evidence to decide with.

**For the user:** under the editor's Timer, a quiet one-line summary, with
"usually" shown only for Fixed tasks and "on time" only for tasks with a due
date. Tapping it expands a tiny list of the last 10 completions (date, minutes
taken against plan). No new page.

**Implementation**
- `web/src/server/lib/task-record.ts` (new): one query on `history` and one
  on `task_events` by `(user_id, task_id)`. The existing
  `history_user_id_completed_at_idx` covers user scoping, and a
  `task_id` index would make it quick, so that's an optional migration. Reuse
  `rowCreditMinutes` and the on-time logic from `stats.ts`.
- All six layers: `useTaskRecord(id)` in `shared/src/queries.ts`.
- Web `routes/tasks.$id.edit.tsx`, mobile `app/tasks/[id]/edit.tsx` (after
  idea 1 lands there).
- MCP: `get_task` returns the same record, so Claude can answer "how often do
  I actually go to the gym?"

**Size:** S–M. **Risks:** the edit page should stay a form, not become a
dashboard. One line, collapsed by default. History rows written before
`task_id` existed won't match, which is acceptable.

---

## 7. Claude can line up a task and break it into steps

**Pitch:** extend the connector so Claude can do the two things that are
hardest in the app: turn a vague task into steps, and queue up the one thing
to do next so it's ready on your lock screen.

**Why**
- The MCP tools (`web/src/server/mcp/tools.ts`, `docs/mcp-connector.md`) can
  read and edit, but they can't touch **selection** or **subtasks**
  individually: `update_task` replaces the whole subtask list. They also can't
  see Jump Back In, Between Time or the Day Recap.
- ADR-0009 already defines how AI writes behave (`withoutClock`: they start no
  clock and resume nothing paused). That makes "select but don't start" a
  well-defined, safe action: the clock keeper starts it on the user's next
  touch, unless they paused (`clock_paused_at`).
- Breaking a task down is the cure for a stuck task (idea 2), and it's what an
  LLM does well.

**For the user**
- *"What should I do next? …OK, set me up on the tax return."* Claude calls
  `select_task`. The task becomes Selected on every device, and the Lock
  Screen Timer shows it (paused). The first tap in the app starts its Timer.
- *"Break 'Plan trip' into steps."* Claude calls `add_subtasks` (append, not
  replace) and the Focus View shows step one.
- *"Tick off 'book flights'."* Claude calls `complete_subtask`, which runs the
  existing step-Done path, including the snooze-away flow rules.
- *"How did yesterday go?"* Claude calls `get_recap`, which reuses
  `getProgressRecap`.
- An MCP **prompt** `plan_my_day` that calls `what_to_do_now` +
  `get_progress_today` and proposes an order and break-downs.

**Implementation**
- `tools.ts`: `select_task` (calls `setSelectionTx` inside `withoutClock`,
  pushing onto Jump Back In), `add_subtasks`, `complete_subtask` (by title or
  index), `get_recap`, and `jumpBackIn` added to `what_to_do_now`. Add each to
  `McpDeps` (`web/src/server/mcp/deps.ts`) and to the tests in
  `web/src/server/mcp/__tests__/`.
- Selecting must still push the Lock Screen Timer (ADR-0004 push hook) so the
  phone shows it.
- No migration. Update `docs/mcp-connector.md` and the CONTEXT.md Between
  Time entry ("Changes made through MCP / AI tools start no clock") to
  mention selection.

**Size:** M. **Risks:** selection is shared across devices. Claude
selecting while the user is running a Timer elsewhere would switch the task,
which the clock rules forbid except by explicit Start. Refuse
`select_task` while a task Timer is running, with a readable tool error.
Still no delete tool.

---

## 8. Done from the Lock Screen

**Pitch:** the Lock Screen Timer gets a second button, **Done**, which
finishes the task and flows to the next one without unlocking the phone.

**Why**
- The Lock Screen Timer's *single control* pauses and resumes (CONTEXT.md,
  ADR-0004). The most frequent step in the daily loop, Done followed by the
  next task, still needs the phone unlocked, the app opened and a tap.
- ADR-0004 already built the hard parts: device-token auth
  (`lockscreen-auth.ts`), an endpoint that applies full app semantics in one
  transaction (`web/src/server/lib/lockscreen-timer.ts`,
  `routes/api/lockscreen.timer.ts`), and push updates. ADR-0009 moved the
  auto-flow server-side, so Done-and-flow is one server call any surface can
  make.

**For the user:** on the Live Activity, a check button next to pause. Done
completes the task exactly as Done in the Focus View does: it credits Done
Minutes, advances a repeating task, and flows to the next Top Task with its
Timer running. With no next task, Between Time starts. The activity updates
in place to the new task. A Child completes itself, not its Keeper. For
honesty, the button appears only while the Timer runs, so a paused task can't
be completed blind.

**Implementation**
- `lockscreen-timer.ts`: a `done` action that calls the same
  `completeTask` + `flowToNextTopTaskTx` path as the Focus View, then runs
  `finalizeProgressSafely`. The existing push sync carries the new state.
- Native: a second App Intent in the widget extension and a layout change in
  the activity (`mobile/lib/lockscreen.tsx` + the Swift target). **This needs
  a new EAS build and runtimeVersion. It can't ship over OTA** (ADR-0004
  consequence).
- `ContentState` gains nothing if the button's visibility follows `running`.
- Undo: the app's in-memory undo stack isn't reachable from the lock screen.
  Either show an "Undo" button on the activity for 10 seconds (a second
  intent hitting `history.$id.undo`), or accept that history-page undo is the
  path back.

**Size:** M. **Risks:** accidental taps in a pocket, which is why it only
shows while running and why the Undo window matters. The Win Moment
celebration wouldn't play, so consider a haptic plus the activity briefly
showing "Day won" when the Done wins the day.

---

## 9. Learned estimates for one-off tasks

**Pitch:** a new one-off task starts with an estimate learned from what
similar tasks actually took, instead of a flat 15 minutes.

**Why**
- #453 set new tasks to 15 minutes by default. Fluid repeating tasks then
  learn (EMA, `shared/src/task-transitions.ts:163–185`), but **one-off tasks
  never learn**, because each one is completed once and deleted. Their guess
  goes straight into the Daily Target (`progress-math.ts`) and into Done
  Minutes credit: `rowCreditMinutes` = `max(planned, actual)`
  (`web/src/server/lib/history-credit.ts`). So a padded guess inflates credit
  and an optimistic one inflates nothing. That gap isn't honest in either
  direction.
- The evidence is in `history`: every completed one-off keeps its snapshot
  (`timeFrame` guess, title, tags) next to `actualSeconds`. Recurring one-offs
  like "Groceries" or "Laundry" get recreated by hand with the same title. The
  `emoji_suggestions` table shows the app already keys on normalized titles.

**For the user:** typing a title in New Task pre-fills the planned time from
the median actual time of past one-offs with the same normalized title, else
the median for its tag, else the user's overall one-off ratio applied to 15.
A small hint shows where it came from: "~25 min, from 6 past". The user can
override it as always. Stats gains one honest number: *"One-offs take you
1.6× your estimate."*

**Implementation**
- `web/src/server/lib/estimates.ts` (new): `suggestEstimate(userId, title,
  tags)` over `history` where `taskSnapshot.repeat = 'No Repeat'`, with title
  normalization shared with `emojis.ts`.
- Endpoint plus `useSuggestEstimate`, wired into `TaskForm` on web and mobile,
  debounced the same way as emoji suggestion (`tasks.suggest-emojis.ts`).
- Stats: add `oneOffEstimateRatio` to `StatsResult` (`shared/src/types.ts`).
- MCP `create_task`: when `timeFrameMinutes` is omitted, use the suggestion.
- No migration. An optional expression index on `history` can come later if it
  gets slow, though per-user history is small.

**Size:** M. **Risks:** a new user has no history, so fall back cleanly
to 15. The suggestion should never overwrite a value the user typed.

---

## 10. Deciding Time: keep the record of Between Time

**Pitch:** record each stretch of Between Time when it ends, so the app can
show how long you spend deciding what's next, the one number the whole
product exists to shrink.

**Why**
- ADR-0009 captures time spent deciding, then deliberately makes it
  invisible. Once taken by a Select it is "plain task time … not tracked
  separately". A Clear discards it outright (`applyBetweenActionTx`,
  `web/src/server/lib/between.ts`). Nothing stores it.
- The recent history is full of Between Time work (#434, #458, #467, #471),
  so this is where the investment is going. Its own outcome still isn't
  measured: is the gap between tasks getting shorter? Does auto-flow (ADR-0005)
  actually cut it?
- Measuring it is honest tracking. It doesn't change any credit.

**For the user:** Stats gains a small **Deciding Time** section: the median gap
between tasks this week compared with last, total deciding minutes, and how
often the 5-minute guard fired. It can also show how many Clears there were
and when. The Day Recap can add one line: "Between tasks: 38 min yesterday
(median gap 2 min)". The bar, Done Minutes and estimates stay exactly as they
are: Between Time still lands on the next task.

**Implementation**
- **Migration:** a `between_segments` table (`user_id`, `seconds`,
  `ended_at`, `outcome: 'taken' | 'cleared' | 'deleted-task'`, `task_id`
  nullable, SET NULL), indexed `(user_id, ended_at)`.
- Write a row inside the existing transactions that end a stretch:
  `takeBetweenTx` (Select) and the `'reset'` (Clear) case of
  `applyBetweenActionTx`.
  Append-only, the same pattern as `task_events`.
- `stats.ts` loads it alongside the other three tables, and `StatsResult`
  grows. `getProgressRecap` adds yesterday's total.
- Web `routes/stats.tsx`, mobile `app/(tabs)/stats.tsx`. MCP `get_stats` gets
  it free.

**Size:** M. **Risks:** a long Between Time that includes lunch skews the
numbers, so report medians, not means, and cap single segments in the
summaries, for example at 60 min. Paused Between Time should count only the
running part, which the bank already gives.

---

## How I'd sequence these

1. **Quick wins first, one PR each:** 1 (mobile editor clock) → 4
   (fits-the-gap) → 5 (snooze until tomorrow) → 2 (stuck nudge). None needs a
   migration, all are mostly shared pure logic with tests, and they make the
   pick → focus → done/snooze loop smoother right away. Ship 5 before 2 so the
   stuck threshold isn't tuned against inflated one-hour snooze counts.
2. **Honest-record batch:** 3 (skip to today, which adds `'skipped'` to
   `task_event_kind`) then 6 (the task's record in the editor). 6 can show
   skipped occurrences once 3 exists.
3. **Connector:** 7 after 2, so `stuck: true` and `add_subtasks` arrive
   together and Claude has a reason to suggest a break-down.
4. **Data features:** 9 (learned estimates), then 10 (Deciding Time). 10
   should go in early *as a migration and writer only*, with the Stats UI
   later, because every week it isn't recorded is data lost for good.
5. **Native build:** 8 (Lock Screen Done) goes with the next EAS build that's
   needed anyway (for example the Expo SDK 55 upgrade that ADR-0004 mentions),
   since it can't ship over OTA.
