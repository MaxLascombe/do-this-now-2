# Exploration: variable available time per weekday

> "When I'm working on weekdays, I would only have the hours outside of work to
> do tasks. Is this something I should actually do?"

Design exploration only, with no code changes. Read against CONTEXT.md,
ARCHITECTURE.md, ADR-0004 (lazy day settlement), ADR-0008 (rolling repeats),
ADR-0009 (Between Time and its amendments), and `docs/feature-ideas-2026-12.md`
(PR #472).

## TL;DR

**Build a smaller version.** Don't build a weekly availability calendar with
blocked windows. Do this instead:

1. **A Sleep setting, then seven "Time available" inputs, one per weekday**
   (e.g. sleep 22:30–07:00; Mon–Fri 5h, Sat–Sun 15h30). Each is a duration
   from 0 to the waking day (24h minus sleep). Sleep replaces the Workday
   start/end in Settings.
2. **Split the Daily Target by available time.** Each day gets the 14-day
   total in proportion to its share of the 14 days' available time. A 3h day
   among 15h days asks for much less than 3h; a long day asks for more than
   an even share. The total stays the same, so the tracking stays honest.
   Work done past a short day's target banks as Lives, as today.

Decided 2026-12-31: (2) ships with (1), not gated on data. Availability
is a duration per weekday, not a window: no per-weekday start/end, no busy
blocks. The Workday controls go; Sleep (bedtime and wake time) sits at the
top of the card instead. "Snooze until
free time" is dropped. Daily tasks are **not** pinned to their own day: on
short days they simply overshoot the target and the surplus becomes Lives.

Blocked windows inside a day, a "you're at work" Now page, holiday exceptions
and calendar import cost a lot more and give little beyond (1)–(2). Most of
that cost lands on the rules this app cares most about: one thing to do now,
the clock keeper, honest tracking.

---

## 1. How "available time" works today

There is exactly one notion of availability, the **Workday**
(`user_settings.workday_start_min` / `workday_end_min`, default 08:30–24:00,
`shared/src/settings.ts`). CONTEXT.md is explicit: *"Only pacing reads it —
minutes done outside the Workday still count."* In practice it has a few more
readers than that:

| Reader | Where | What it does with the Workday |
| --- | --- | --- |
| Pacing Tick | `shared/src/pacing.ts` `computeSchedule`, used by `web/src/components/TopBar.tsx` | Spreads the Daily Target linearly from start to end. `isBeforeWorkday` hides "behind" before start. |
| Win ETA | `shared/src/progress-display.ts` `computeWinEta` | Tick pace = `todo / workdayLen`. Projects from `max(now, start)`. |
| Daily Target cap | `web/src/server/lib/progress-math.ts` `computeDayTarget` | `min(todo, max(steadyState + 60, workdayLen))`. The target never exceeds the Workday length unless recurring load alone demands more. |
| Lazy settlement | `web/src/server/lib/progress.ts` `settlePastDays` | Recomputes each absent day's target with `computeDayTarget`, using the settings as they are *now* (ADR-0004 drift accepted). |
| Mobile notifications | `mobile/lib/notifications.ts` | The Morning Brief fires at `workdayStartMin`. The at-risk alert uses `workdayEndMin` and tick pace. |
| Readouts | `web/src/components/MobileChrome.tsx`, `mobile/components/TopProgress.tsx`, settings pages on both platforms | Display and edit the window. |
| MCP | `get_progress_today` returns `ProgressTodayResult`, which carries `workdayStartMin/EndMin` | Passed through to the model. |

What does **not** read it, and is often assumed to:

- **Ranking** (`shared/src/task-sorting.ts` `sortTasks`) is a stack of boolean
  tiers: not snoozed → due-time passed → due/overdue → due today → strict →
  has timer → quick win → won't come back for 2 days / today → due date →
  due time → timeFrame. It reads `today` and `now`, never the Workday, never
  "how much time is left".
- **The Top Tasks / Counting window** reads `horizonDays`, not the Workday.
- **Snooze** is always one hour (`snoozeTaskTransition`, `HOUR_MS`).
  "Snooze until Workday start" doesn't exist yet. It's idea #5 in PR #472.
- **Between Time** explicitly ignores the Workday. ADR-0009, amendment
  2026-12-23: *"this ADR never stopped Between Time outside the Workday window
  … the 5-minute guard remains the only check."*
- **Due times, strict deadlines, repeats, Except, Repeat Until** are all by
  calendar day plus optional wall-clock time. None of them knows about
  availability.
- **Streak / Lives / Stats**: `daily_progress` stores only `streakBeforeToday`
  and `lives` per day, not the target. The Recap reads verdicts from those
  rows. Stats' heatmap shades done minutes by percentile.
- **Lock Screen Timer**: shows the clock, no availability.
- **Time zones**: the server never stores a zone. Every request carries a
  `tzOffsetMin` (`X-Tz-Offset`, or MCP's `timeZone` → offset, defaulting to
  `MCP_DEFAULT_TIME_ZONE` then UTC). "Today" and its weekday come from
  `getUserToday(tzOffsetMin)`.

**The Daily Target** is derived, never set: all due work inside the horizon
(overdue included, occurrences walked with `projectNextOccurrence`) plus
today's done, divided **evenly** by `horizonDays`, then capped. The even split
is the thing that clashes with "weekdays are shorter".

## 2. What problem are we actually solving?

The idea touches four separate symptoms. They have different fixes:

| Symptom on a workday | Cause | Needs blocked windows? |
| --- | --- | --- |
| The Pacing Tick says "behind" all day, the Win ETA is wrong, and the at-risk notification fires while I'm at work. | Pacing assumes 08:30–24:00 every day. | No, a later Workday start on weekdays is enough. |
| Weekday targets are hard, weekend targets are easy, so I lose weekdays. | The even split over the horizon. | No, capacity weighting is enough. |
| I snooze things during the day and they pop back every hour while I'm at work. | Snooze is fixed at one hour. | No, "until free time" is enough. |
| A task due at 18:00 with 2h planned can't fit when I'm free only from 17:00. | Ranking doesn't model feasibility. | Partially. See §3.2: the fix is a hint, not a re-rank. |

None of the four strictly needs a model of *blocked windows*. A Workday per
weekday already says "I'm not available before 17:00 on Monday".

## 3. Implications of the full version

"Full version": a weekly schedule with one or more available windows per
weekday (or, put the other way, blocked windows such as work 9–5 Mon–Fri),
plus exceptions for holidays.

### 3.1 Data model and migration

- Option A, a jsonb on `user_settings`: `weekly_schedule jsonb null`, shaped
  `Array<7 × Array<{startMin, endMin}>>` and indexed by JS `getDay()`. Null
  means "use the single window", so the migration is additive and free, and
  absent rows still mean defaults (ARCHITECTURE.md's data-model note).
- Option B, a `schedule_windows` table with one row per window. It's more
  normalised, but this is single-user settings data that's always read whole.
  Overkill.
- Exceptions ("Dec 24–Jan 2 is a weekend") need *another* jsonb list of date
  ranges plus a "which schedule applies" field. That makes it a second Except
  concept with different semantics (it changes capacity instead of skipping
  occurrences), and CONTEXT.md already warns against "vacation mode" and
  "blackout" vocabulary for Except.
- `settingsInputSchema` grows a nested refine: windows sorted, not
  overlapping, each ≥ 30 min, and at least one window per day (or explicit
  "day off" semantics, see 3.3).
- `ProgressTodayResult` has to carry either the whole schedule or today's
  resolved windows. Old mobile builds read `workdayStartMin/EndMin`, so those
  must keep meaning something (today's first start and last end).

### 3.2 Ranking and urgency

The ranking doesn't read time capacity at all, so availability doesn't change
the order **unless we add a new tier**. The example: a task due today at
18:00 with 2h planned, on a workday where only 17:00–22:00 is free.

- **Today:** from midnight it's in the "due today" tier. At 18:00 it jumps to
  "due-time passed". All day it outranks anything due tomorrow. That's already
  correct *ordering*. The user isn't looking at the list at 11:00 anyway.
- **What availability adds is feasibility.** At 17:00 there's 1h of free time
  before 18:00 against 2h planned (minus any timer time already logged).
  Moving it up a tier doesn't make it fit. The honest outputs are:
  - a **"won't fit before 18:00" hint** on the row (web and mobile TaskRow),
    nudging toward Move it (the Quick Due Picker) or Break it down, as the
    Stuck nudge does;
  - or, for a strict deadline, an earlier warning the *previous* free window
    ("start this before work tomorrow"). That's planning, and the
    2026-07-21 plan rejected week-ahead planning.
- **The cost:** "remaining free minutes between now and T" becomes a function
  of (schedule, tz, now, T), evaluated per task on server (`listTopTasks`,
  the ADR-0009 auto-flow) and client (optimistic re-sorts in `queries.ts`).
  It has to be deterministic on both sides, or the server's flowed-to task and
  the client's predicted one disagree. ADR-0001 and ADR-0006 already show how
  costly server/client disagreement on "what's current" is.
- **Where it fits cleanly:** idea #4 in PR #472, **fits-the-gap ranking**,
  already proposes a `nextBoundary(tasks, now)` helper ("Pick up kids 15:30")
  and a `fitsGap` flag that only reorders inside a tier. The end of today's
  Workday is just another boundary: "fits before 23:00". That needs no
  blocked-window model, only today's Workday end.

### 3.3 Daily Target scaling

There are two ways to make a workday "lighter":

- **Set per weekday** (a "Mon–Fri 1h, Sat–Sun 3h" target). It breaks the core
  rule that the Daily Target *is derived, never set*. It would drift from
  actual due work and stop draining backlog honestly. Rejected.
- **Capacity-weighted derivation.** Replace the even split
  `(dueInHorizon + done) / horizonDays` with
  `(dueInHorizon + done) × cap(today) / Σ cap(d) for d in horizon`, where
  `cap(d)` is that day's available minutes. The steady-state floor
  (`theoreticalMinimum`) scales the same way:
  `steady × cap(today) / avgCap`. The total asked over the horizon is
  unchanged. It just lands where the time is. This keeps "derived, never set"
  and "honest".

Knock-on effects:

- `findMinimumDaysNeeded` / `findMinutesOnTargetDay` (the `daysUntilAllDone` /
  `minutesToReduceTomorrowDays` readouts) assume equal days. They need the
  same weighting, or their numbers stop agreeing with the bar.
- **Streaks**: a lighter weekday target makes weekday wins easier and weekend
  wins harder. Lives already move weekend surplus onto weekdays: finishing
  past a won Saturday's target banks Lives that shrink Monday's remaining
  work. The weighting makes explicit what Lives approximate. The difference
  shows when you *lose* a weekend: under the even split the bank is wiped and
  Monday is hard; under the weighting Monday was never as hard.
- **Zero-capacity days** (0h available) give target 0, which settles as a
  Won Day under the existing rules: the streak extends and anything done
  banks as Lives. *Decided 2026-12-31: allowed.* It's a planned day off, not
  a dodge: its share of the work has already moved to the other days, so the
  total asked is unchanged. The week must have some available time (at least
  one day above 0).
- **History comparisons**: past `daily_progress` rows don't store targets, so
  nothing old is rewritten. Lazy settlement recomputes absent days with the
  *current* schedule. Changing the schedule mid-gap shifts those verdicts,
  the same drift class ADR-0004 already accepts. The heatmap shades done
  minutes and is unaffected. A "won-day rate by weekday" stat would become
  meaningful, and it's also the measurement that tells you whether you need
  weighting at all (see §5).
- **Morning Brief**: `notifications.ts` already schedules *tomorrow's* brief
  with *today's* `todo`. Under the weighting, Friday's brief would show
  Thursday's (light) target on a Saturday. The brief has to ask for the
  target date's number, or say less.

### 3.4 Snooze and "until tomorrow"

*Decided 2026-12-31: not doing this. Kept for the record.*

- Snooze is one hour today. During a blocked window, a snoozed task comes
  back mid-meeting, and the snooze-wake notification fires at work.
- With availability, "Snooze until tomorrow" (idea #5) becomes **"Snooze
  until free time"**: the next Workday start, which is *later today* on a
  weekday morning (snooze at 10:00 → back at 17:00) and tomorrow's start in
  the evening. Same single snooze, same `snoozeCount` +1, no due-date change.
- The full model adds nothing a per-weekday Workday doesn't already give
  here, unless there are several windows a day ("next window" vs "next day").
- Also consider letting the plain one-hour snooze end at the next window if
  it would wake inside a blocked window. It's a small rule, but it makes
  Snooze's meaning depend on settings. Better to keep it explicit in the
  choice the user makes.

### 3.5 The Now page during blocked hours

The options, in increasing order of how much they hurt:

- **Show everything (today's behaviour).** It's honest, and any task stays
  selectable regardless of rank, due date or snooze state (CONTEXT.md, Selected
  Task). A lunch-break quick task still works.
- **Dim plus one line** ("Work until 17:00 · 3 tasks ready after"). It's
  cosmetic and cheap, but it's another state on two platforms (ADR-0005
  parity: copy, colors and layout must match).
- **Show only quick wins.** That changes the Top Tasks definition by time of
  day. CONTEXT.md's Top Tasks, Jump Back In and the Daily Target all share
  *one* visibility rule ("one shared rule: snoozed, all subtasks done…").
  Splitting it by clock time ripples into Jump Back In, the auto-flow and the
  MCP `what_to_do_now`.
- **Hide everything / "you're at work" state.** It contradicts "any task is
  selectable" and the clock keeper (ADR-0009): opening the app is "using the
  app", so a clock starts. A hidden list with a ticking Between Time is the
  worst of both.

**Between Time** is where work hours could hurt today: opening the app at
work to capture a task is a task action (`createTask` settles the clock), so
Between Time starts and runs until the 5-minute guard nags. That's real
friction, but it doesn't depend on weekdays, and the 2026-12-26 amendment's
recorded Pause already covers the deliberate case. Making the keeper
Workday-aware would reopen an ADR that has been amended three times in two
weeks to get exactly right. Leave it alone. If capture at work turns out to be
the itch, the fix is "capturing a task doesn't start Between Time", which is
narrower and has nothing to do with schedules.

### 3.6 Holidays and exceptions

- A per-weekday schedule is wrong on public holidays, sick days and
  vacations. The pacing is off, and under the weighting the target is too
  light.
- Reusing the **Except** idea (inclusive date ranges by calendar day) is the
  natural shape: "treat Dec 24–Jan 2 as Saturday". But Except is per *task*
  and means "skip occurrences". A schedule exception is per *user* and means
  "change capacity". Same UI shape, different concept, so it needs a new
  glossary term and editor surface on both platforms.
- Cheaper truth: without exceptions, a holiday just has a light target that's
  easy to win. That's a mild dishonesty in the user's favour, which Lives
  already treat as a feature ("banked rest days are a feature"). Defer
  exceptions until they hurt.

### 3.7 Time zones

- Weekday is derived from `getUserToday(tzOffsetMin)`, which is fine.
  Windows are in local wall-clock time and follow the device. A traveller's
  "work 9–5" moves with them, which is usually right.
- Settlement for past days uses the *current* offset (already true). Weekday
  boundaries can shift by one day near midnight after travel. Accepted drift.
- MCP without `timeZone` falls back to `MCP_DEFAULT_TIME_ZONE`/UTC. A wrong
  weekday near midnight would give a wrong window. That's already true for
  "today" and isn't made worse.
- DST: windows are minutes-of-day, so they're unaffected. Piecewise pacing
  across a DST night is a non-issue because the Workday never spans
  midnight (max 24:00).

### 3.8 Web, mobile, MCP parity

- **Server-resolved fields are the parity lever.** If `ProgressTodayResult`
  keeps `workdayStartMin/EndMin` but the server fills them with **today's**
  resolved window, then TopBar, MobileChrome, `TopProgress`, `computeWinEta`,
  the at-risk notification and MCP `get_progress_today` all become correct
  with **no client change**. Already-shipped mobile builds benefit too.
- Things that still need client work: both settings editors, the Morning
  Brief (it needs *tomorrow's* start; settings must return the week), and any
  new chips or states (fits-the-gap, won't-fit, at-work) on both TaskRows.
- MCP: `snooze_task` gains `until`, and `get_progress_today` already carries
  the resolved window. A `get_settings`-style read of the week is optional.
- Lock Screen Timer: no change in any version (ContentState untouched, no
  native rebuild).

### 3.9 Editing a weekly schedule

- **Full version:** a 7-row grid, each row holding one or more start/end
  pairs, add/remove window, "copy to weekdays", plus an exceptions list. On
  mobile that's a stepper-heavy screen (the current mobile editor uses
  ± steppers per value, `mobile/app/settings.tsx`). It's the biggest piece of
  UI in Settings by far.
- **Sleep, then seven "Time available" inputs (decided 2026-12-31).** The
  Settings "Progress" card becomes:

  ```
  Progress
  Sleep                   22:30 – 07:00    8h30
  Time available
    Mon                   5h
    Tue                   5h
    Wed                   5h
    Thu                   5h
    Fri                   5h
    Sat                   15h30 · all day
    Sun                   15h30 · all day
                          56h a week
  Target horizon          14 days
  ```

  - **Sleep is first and replaces the Workday start/end.** Two controls,
    bedtime and wake time, in half-hour steps (selects on web, ± steppers on
    mobile), with the length beside them. The waking day is everything
    outside it.
  - **Why a window and not a single "8h" number:** four readers need clock
    times, not just a length. The Pacing Tick and Win ETA start at wake time;
    the at-risk alert counts down to bedtime; the Morning Brief fires at wake
    time. A duration alone would leave all four without an anchor.
  - **Storage doesn't change.** Wake time is today's `workday_start_min` and
    bedtime is `workday_end_min`; Sleep is the same window read from the
    other side. No migration, and every existing reader (TopBar,
    MobileChrome, TopProgress, notifications, MCP `get_progress_today`) keeps
    working. Only the Settings labels and the glossary change: CONTEXT.md's
    **Workday** becomes **Sleep** / the waking day. Renaming the columns can
    wait or never happen.
  - **Bedtime is 24:00 at the latest for now.** The day boundary is midnight,
    and pacing works in minutes since midnight. A bedtime after midnight
    (e.g. 01:00) needs pacing to wrap past 24:00, a follow-up.
  - **Time available rows:** one per weekday, a duration in half-hour steps,
    **min 0, max the waking day** (07:00–22:30 → 15h30, shown as "15h30 ·
    all day"). Defaults are the max, which is exactly today's target, so no
    toggle is needed. Changing Sleep clamps any row above the new waking day.
  - A footer shows the week ("56h a week"), and the hint line says "Days with
    more time ask for more; the total stays the same."
  - Saves on every change, as the card does today. No Save button.
  - Validation: sleep ≥ 30 min and leaving at least 30 min awake (today's
    rule, mirrored); each row 0 … waking day; the week above 0.

### 3.10 Cost against benefit

Rough touch count for the **full version**: schema + validation; settings
editor ×2 (with multi-window and exceptions); piecewise pacing and Win ETA
across non-contiguous windows; capacity weighting in three target functions;
a feasibility tier or hint in `sortTasks` evaluated identically on server and
client; a blocked-hours Now page ×2; keeper/Between Time exceptions (an ADR
change); snooze changes; notification scheduling around windows; MCP fields;
a schedule-exception concept. **L–XL**, and it adds a permanent "which window
are we in?" input to logic that is currently pure over (tasks, today, now).

The benefit over the smaller version is mostly multi-window days (a free
hour *before* work) and holidays. A morning window before work is already
handled by the existing rule *"minutes done outside the Workday still
count"*: set Monday's Workday to 17:00–23:00 and a 07:30 workout still
credits. The Pacing Tick just reads "ahead".

## 4. Lighter alternatives

| Alternative | Verdict |
| --- | --- |
| **Per-weekday Workday window** (one start/end per weekday) | **No (decided 2026-12-31): a duration per weekday instead.** A window would also fix pacing, but the target split only needs the number of hours, and seven durations are a simpler input. |
| **Time available per weekday** (seven durations, 0 … waking day), under a **Sleep** setting that replaces the Workday | **Do it.** The input the target split reads. S. |
| **Per-weekday Daily Target (set by hand)** | **No.** It breaks "derived, never set" and stops tracking real due work. Capacity *weighting* of the derived target gets the same feel honestly. |
| **Capacity-weighted target** (from the per-weekday available time) | **Do it, with phase 1.** On real data a per-weekday Workday alone leaves weekday targets unchanged (§6); the weighting is what makes short days lighter and long days heavier. |
| **Daily tasks pinned to their day** ("routines stay put": dailies count on their own day, the rest is spread by the time left after them) | **No.** More accurate on short days, but more rules. On short days the routines just overshoot the target and the surplus banks as Lives. |
| **A single "focus window" per weekday** | It's the per-weekday Workday under another name. Don't introduce a second concept next to the Workday. |
| **"Work hours" that pause Between Time and dim the Now page** | **No.** It fights ADR-0009's clock keeper and the recorded Pause, which already covers deliberate stops. If capture-at-work Between Time is the real itch, fix that narrowly. |
| **Surface levels by time of day / quick-only during work** | **No.** It splits the one visibility rule shared by Top Tasks, Jump Back In, the Daily Target and MCP. The "Anytime" level was already retired for showing the wrong work. |
| **Snooze presets (until free time)** | **No (decided 2026-12-31).** Not needed. |
| **Fits-the-gap ranking** (idea #4) with the Workday end as a boundary | **Do it (when #4 ships).** "Fits before 23:00" falls out for free and covers most of "can this still fit today?". +XS on top of #4. |
| **Calendar import** (ICS/Google) | **No for now.** OAuth or ICS polling, privacy, a sync job and a time-zone-correct event model in an app with no cron (ADR-0004 rejected a cron for less). It's the "real" answer to blocked windows but 10× the cost. Revisit only if fits-the-gap proves boundaries are valuable. |
| **Holiday exceptions** | **Defer.** A holiday's light target is an error in the user's favour, which Lives already treat as a feature. |

## 5. Recommendation

**Do a smaller version: seven "Time available" inputs, and a Daily Target
split by available time. Don't build blocked windows, an at-work Now state, holiday
exceptions or snooze presets.**

Why, in this codebase's terms:

- **One thing to do now.** The Now page's job is to pick the next task.
  During blocked hours the user isn't asking. Changing what it shows by clock
  time adds states without improving a single decision. The decision that
  *does* get better, "what fits before I stop tonight", comes from
  fits-the-gap with the Workday end as a boundary.
- **Low friction.** A weekly calendar editor is the heaviest Settings screen
  imaginable, on two platforms. Seven duration rows that default to
  "all day" are one more block, and change nothing until touched.
- **Honest tracking.** The Daily Target is derived from due work. Weighting
  it by capacity keeps it derived and keeps the total. A hand-set per-day
  target would make the streak lie. A 0h day is allowed because its work has
  already moved to the other days.
- **Minimum blast radius.** The ranking, Top Tasks visibility, clock keeper,
  settlement, repeats and Except all stay unchanged. The one new input is
  today's available time, resolved on the server from `tzOffsetMin`.
- **The existing rule absorbs the edge cases**: "minutes done outside the
  Workday still count". A free hour before work, a lunch-break task, a late
  night all still credit.

### Phased plan

| Phase | What | Size |
| --- | --- | --- |
| **1. Sleep and Time available** | Settings: Sleep (bedtime / wake) replaces the Workday start/end, stored in the existing `workday_end_min` / `workday_start_min` (no migration). New `user_settings.available_min_by_weekday jsonb null`: 7 integers (minutes, multiples of 30, indexed by `getDay()`); null = every day at the waking day's length, so nothing changes until it's set. `settingsInputSchema`: each row 0 … waking day, sum > 0; a shorter waking day clamps the rows. One resolver, `availableFor(settings, date)`, in `shared/src/settings.ts`. Web and mobile Settings: the card in §3.9. CONTEXT.md: **Workday** → **Sleep** (and the waking day), new **Time Available**. Tests: the resolver and the clamping. | S |
| **2. Daily Target split by available time** | See "The split" below. `calculateTodoForDays` divides by Σ available time instead of days; the floor and cap use today's share; `findMinimumDaysNeeded` / `findMinutesOnTargetDay` get the same weighting. Settlement of past days uses each day's own weekday (ADR-0004 drift if the schedule changes mid-gap). The Morning Brief asks for the target day's target, not today's. CONTEXT.md: amend **Daily Target**. Short ADR: the split, Lives absorbing short-day surplus, streak implications. Unit tests in progress-math: equal days reproduce today's target exactly; a 3h day among 15h days; the floor scaling. | M |
| **3. Fits-the-gap with the Workday end** | When idea #4 ships, `nextBoundary` also considers today's Workday end, giving "fits before 22:30". No blocked-window model needed. | XS on top of #4 (S) |
| *Not planned* | Snooze until free time, daily tasks pinned to their day, several windows per day, blocked-hours Now state, Workday-aware clock keeper, schedule exceptions/holidays, calendar import. | (L–XL avoided) |

Ship 1 and 2 together: phase 1 is only the input; phase 2 is what reads it.

**Pacing stays on the waking day** (wake time to bedtime). With a duration
and no window, the app doesn't know *when* the free time is, so the Pacing
Tick, Win ETA and at-risk alert keep spreading the (now smaller) target
across the whole waking day. On a 5h weekday the target is about 3h10, so mid-afternoon the tick
says about 1h30 "should" be done while you're at work. If that reads wrong in
practice, the follow-up is to pace short days into the *last* N available
hours before bedtime (an "evening" assumption), not to add windows.

### The split

Today (`web/src/server/lib/progress-math.ts`):

```
todo      = ceil((dueInHorizon + doneToday) / H)
cappedTodo = min(todo, max(steady + 60, workdayLen))
```

where `dueInHorizon` is every occurrence due on or before today + H (overdue
included), `steady` is the recurring load per day (`theoreticalMinimum`), and
H = `horizonDays` (14).

Proposed, with `avail(d)` = day d's Time available (default: the waking
day's length, 24h minus sleep):

```
share      = avail(today) / Σ avail(d) for d in today … today+H−1
todo       = ceil((dueInHorizon + doneToday) × share)
avgAvail   = Σ avail / H
floor      = steady × avail(today) / avgAvail + 60
cappedTodo = min(todo, max(floor, avail(today)))
```

- **Equal days reproduce today's target exactly** (share = 1/H, floor =
  steady + 60). Anyone who never opens the per-weekday setting sees no change.
- **The floor has to scale.** Unscaled, `steady + 60` (about 6h30 on the data
  below) overrides every short day and undoes the split.
- **Use the whole day's available time, not what's left of it**, so the
  target doesn't shrink through the evening.
- **Doing more than a short day's target is fine.** The surplus banks as
  Lives and shrinks the long days. A lost long day still wipes the bank, per
  the existing Lives rules.
- **A 0h day** has share 0, so its target is 0 (the floor's +60 never
  applies because `todo` is already 0). See §3.3 for what that does to the
  streak.
- A horizon of 14 days holds exactly two of each weekday, so with a fixed
  weekly schedule `share` is simply `avail(today) / (2 × weekly hours)`.

## 6. The numbers on real data

Projected from the production task list on 2026-12-31 (63 tasks), using the
app's own occurrence walker (`projectNextOccurrence`, `repeatFrequencyDays`,
`computeDayTarget`). The simulation assumes the target is done exactly each
day, earliest due first, for 28 days; averages are over days 15–28, once the
current backlog has settled. Example schedule: Mon–Fri 17:30–22:30 (5h),
Sat–Sun 07:00–22:30 (15h30), 56h a week.

- Due in the next 15 days, overdue included: **87h**.
- Recurring load: **5h31 a day on average, 38h37 a week** (69% of the 56h).
- Tasks that repeat daily or nearly daily: about **3h50 a day**.

| Day | Available | Target today | Shorter Workday only | Split by available time |
| --- | --- | --- | --- | --- |
| Mon–Fri | 5h00 | ~5h20 | ~5h20 | ~3h10 |
| Sat | 15h30 | 5h41 | 5h41 | ~11h25 |
| Sun | 15h30 | 5h39 | 5h39 | ~10h30 |
| Week | 56h | 38h19 | 38h19 | 37h59 |

- **A shorter weekday Workday alone changes nothing** (the alternative
  considered first). The cap `max(steady + 60, workdayLen)` is about 6h30
  here, above a 5h evening, so weekdays still ask for about 5h20 in 5h. Only
  the split moves the target.
- **With the split**, weekdays ask for about 3h10 and weekend days for about
  11h. Daily tasks (about 3h50) overshoot the weekday target by about 40 min,
  which banks roughly 3h20 of Lives a week and brings the effective weekend
  down to about 9h.
- **The example from the discussion:** with 3h available today and 15h on
  each of the other 13 days, today's share is 3 / 198 ≈ 1.5%. Against 87h due,
  today's target is **about 1h20**, well under the 3h available.
- With 7h30 weekday evenings (e.g. 15:00–22:30), the split gives about 4h on
  weekdays and about 9h on weekend days.

The simulation is a projection, not a replay: real days won't match the
target exactly, and the ranking isn't simply "earliest due first".
