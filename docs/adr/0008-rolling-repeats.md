# Rolling repeats

Repeats were always anchored: completing a task advanced its due date by one interval from the *old* due date, so being behind stayed behind. Right for quota-style habits ("read 30 min/day"), wrong for spacing-style ones ("call family weekly"): three days late, the next call came due four days later.

Decision (grill session 2026-12-13): a per-task boolean `rolling`. Every "when's the next one?" question goes through one helper, `nextOccurrence(task, today)`, which for a Rolling task returns `nextDueDate({ ...task, due: today })` and otherwise plain `nextDueDate(task)`. It is used by both server completion paths, the client's optimistic completion, the two "won't come back" ranking flags, and the Daily Target occurrence walkers.

- **Always today + interval**, including when finished early — the setting means spacing between doings, one rule.
- **Every repeat type** uses the same rule (weekday patterns resume at the next matching day after today).
- **Daily Target**: a Rolling task's first occurrence counts once at its due date; if that is past, later occurrences step from today. Overdue debt collapses to one occurrence.
- **Fluid-only**: `rolling` is forced false on save for Fixed, non-repeating, and zero-timeframe (Child) tasks. Fixed means time owed each interval — the opposite of Rolling — so N-completion catch-up never meets Rolling.
- **Ranking**: an overdue Rolling task earns the "won't come back today" flags, so it tends to rank slightly higher than its anchored twin. Accepted: one action clears it.

Shipped alongside: the Fluid/Fixed choice is hidden on one-off tasks, which are stored as Fluid (Keepers excepted, since Keepers must be Fixed) with a one-time migration of existing one-off Fixed tasks; `timeframe_type` defaults change from `fixed` to `fluid` in the schema and input validator to match the forms; Fixed's description says "carries over" instead of "rolls into".

Consequence accepted: a new one-off task can't become a Keeper (Keepers must be fixed). One-off Keepers were never workable anyway — completing a one-off deletes its row, which the FK RESTRICT blocks while Children exist — so Keepers are repeating tasks in practice. Existing Keepers keep their type.
