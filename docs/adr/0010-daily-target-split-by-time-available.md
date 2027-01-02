# Daily Target split by Time Available

Decided 2026-12-31 (exploration: `docs/explorations/variable-availability.md`, PR #479). The Daily Target spread upcoming due work evenly over the horizon: `ceil((dueInHorizon + done) / H)`. With a job on weekdays that asked for about 5h20 on a 5h evening and the same on a 15h Saturday, so weekdays were lost and weekends were easy.

Decision:

- **Sleep replaces the Workday in Settings.** A bedtime and a wake-up time; the Waking Day is everything else. It's stored in the existing `workday_start_min` / `workday_end_min` columns, so pacing, the Win ETA, the at-risk alert, the Morning Brief and every client keep reading the same fields. Clock times are needed, not just a length: those four readers anchor on wake-up or bedtime.
- **Time Available: seven durations, one per weekday**, 0 to the Waking Day (`user_settings.available_min_by_weekday`, Sunday-indexed, null = every day all of its Waking Day). Durations, not windows: the split only needs how much time a day has.
- **The split.** Today's target is `ceil((dueInHorizon + done) × avail(today) / Σ avail(d))` over the horizon's days; the recurring floor is scaled by the same share and the cap is the day's own Time Available. Computed as a ratio of integers, so equal days reproduce the old even split exactly.
- **Daily tasks aren't pinned to their day.** On short days they overshoot the target and the surplus banks as Lives, which then shrink the long days.
- **A 0h day asks for nothing and is won.** It's a planned day off: its share has already moved to the other days, so the total asked is unchanged. The week must have some time.
- **Pacing stays on the Waking Day.** The app knows how much time a day has, not when, so the Pacing Tick spreads the (smaller) target across wake-up to bedtime.

Considered and rejected: a Workday window per weekday (doesn't move the target: the cap `max(steady + 60, workdayLen)` sits above a 5h evening), a hand-set per-weekday target (breaks "derived, never set"), blocked windows / busy blocks, and pinning daily tasks to their day.

Consequences:

- Older clients that don't send `availableMinByWeekday` leave the stored rows alone; rows above a shrunk Waking Day are clamped on read.
- Settlement in arrears recomputes each past day with its own weekday's Time Available as it is now; changing the rows mid-gap shifts those verdicts (the ADR-0004 drift).
- `ProgressTodayResult.tomorrowTodo` gives the Morning Brief tomorrow's target, since it can now differ from today's.
- A lost long day still wipes the whole bank, including a week of short-day surplus.
