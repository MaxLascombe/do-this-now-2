# Between Time: the clock never stops unless you pause

Decided 2026-12-13 (grill session). Time spent deciding what to do next — after pressing Esc, after Done with nothing to flow to — was lost: Return paused the timer and nothing counted until the next Start. The rule now is **a clock is always running unless the user pauses**. While nothing is Selected that clock is **Between Time**, and the next Select adds all of it to the selected task's (resolved) Timer.

Decisions:

- **Starts only from running time.** Between Time starts when a running Timer loses its selection — Return, Snooze, Delete, Done with no next task. Leaving a paused task starts nothing: pausing already meant "I stopped".
- **Done and Snooze flow server-side.** ADR-0005's auto-flow moves from the client (which picked `tasks.find(t => t.id !== id)` from the pre-completion list — so a repeating task that still ranked first could never be picked again) to the server: the action commits, then the server ranks Top Tasks from the new state and selects the first. Snooze now flows too, while the timer was running. One path for web and mobile.
- **Delete doesn't flow — it conserves.** Deleting the Selected Task moves its banked time into Between Time (running if it was running) and selects nothing, so the time stays visible instead of silently landing on some next task. A Child's time is already on its Keeper; only the clock carries on.
- **Any Selected task owns its time**, including one the auto-flow picked. No provisional state — Esc 40s after a flow leaves those 40s on the flowed task.
- **Behaves like a Timer.** Same widget: pause/resume, ± adjust, adjust modal, Clear (discards). Paused Between Time keeps its bank; the next Select still takes it.
- **5-minute guard.** Like the Runaway Guard: an on-screen banner and a phone notification once Between Time passes 5 minutes, offering to clear it.
- **Lock Screen Timer follows the clock**, not the selection: it shows "Between tasks" (no plan) while Between Time is non-zero, and ends only when nothing is Selected and Between Time is 0. Reuses the existing ContentState (placeholder task id, `targetMinutes: 0`), so no native rebuild.
- **Plain task time once added.** Credits Done Minutes, trains fluid estimates, counts toward fixed targets and guards. Not tracked separately.
- **Undo of a flow reverses everything**: the original task is re-selected with its clock running (taking any Between Time), the flowed-to task paused with what it accrued.

Storage: `user_state.between_started_at` / `between_accumulated_seconds`, the same running/banked math as task timers. Taking Between Time into a task happens in the Select transaction, so concurrent devices can't double-count it.

Supersedes ADR-0005's "Snooze, delete, and Return still exit to the list".
