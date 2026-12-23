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

## Amendment 2026-12-23: every task action keeps a clock running

"Starts only from running time" left the user with no clock at all after several Now-page actions: snoozing, completing, deleting or Returning from a *paused* Selected Task, and any row action (Done, Snooze, Snooze from here, Wake, Delete, an edit, an Undo) while nothing ran. Time spent deciding after those was lost again — the problem this ADR set out to fix. The rule is now:

- **After any action that changes task state, a clock runs.** With a task Selected that is its (Child→Keeper) Timer, resumed if paused — editing it, ticking a subtask, Subtask Done, or acting on another task all restart it. With nothing Selected it is Between Time; leaving a paused task starts it too. The action itself shows the user is back.
- **Opening the editor counts too.** Edit from the Now page starts the edited task's Timer (selecting it, taking any Between Time), only while no task Timer runs — a running Timer, another task's or its own, is never replaced. The editor sends nothing on open, so this one trigger lives client-side (`useStartTimerOnEdit`).
- **Between Time never runs while a task is Selected.**
- **Already running → untouched.** Same start time and bank; settling never restarts it.
- **A Pause holds until the next task action.** Pausing a Timer (pause-at-target auto-complete included) or pausing Between Time never runs through the rule itself, so the clock stays stopped while the user does nothing. The next task action resumes the clock — the Selected Task's Timer, or Between Time keeping any paused bank.

One place on each side: `settleClockTx` (server, `timer-core.ts`), called last inside every task action's transaction — complete, snooze, snooze-many, unsnooze, delete, unselect, update, uncomplete — so web, mobile, REST and MCP all share it; and `settleClockInCache` (client, `queries.ts`) in the matching optimistic updates. Either way the server banks any other task Timer still running (only the Selected Task's may run).

Not exceptions: this ADR never stopped Between Time outside the Workday window or after the Daily Target, and neither does the amendment — the 5-minute guard remains the only check on a long Between Time.

Supersedes "Starts only from running time" above.
