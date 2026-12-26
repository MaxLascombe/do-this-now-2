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
- **Between Time never runs while a task is Selected.**
- **Already running → untouched.** Same start time and bank; settling never restarts it.
- **A Pause holds until the next task action.** Pausing a Timer (pause-at-target auto-complete included) or pausing Between Time never runs through the rule itself, so the clock stays stopped while the user does nothing. The next task action resumes the clock — the Selected Task's Timer, or Between Time keeping any paused bank.

One place on each side: `settleClockTx` (server, `timer-core.ts`), called last inside every task action's transaction — complete, snooze, snooze-many, unsnooze, delete, unselect, update, uncomplete — so web, mobile, REST and MCP all share it; and `settleClockInCache` (client, `queries.ts`) in the matching optimistic updates. Either way the server banks any other task Timer still running (only the Selected Task's may run).

Not exceptions: this ADR never stopped Between Time outside the Workday window or after the Daily Target, and neither does the amendment — the 5-minute guard remains the only check on a long Between Time.

Supersedes "Starts only from running time" above.

## Amendment 2026-12-23 (later): a clock runs while you use the app

Task actions were only part of it: opening the app, coming back to it, navigating, opening an editor or creating a task left no clock after a Pause or a Clear, and calling "start" from more and more buttons didn't scale. The principle is now **a clock runs whenever the user is using the app**, the Selected Task's Timer or Between Time, and **a running task Timer is never switched to another task** except by an explicit Start.

- **One clock keeper per app, mounted at the root** (web `ClockKeeper` on `pointerdown`/`keydown` in the capture phase plus the tab becoming visible; mobile `ClockKeeper` on any touch-down plus the app coming to the foreground; both also on open and whenever the open editor changes). No screen calls "start" itself. With a clock already running it does nothing and sends nothing.
- **One decision, `planClock`** (`shared/src/clock.ts`), shared by the client's prediction and the server's `keepClock` (`POST /api/selection/clock`, server fn `keepClock`). In order:
  1. A clock lent to an editor that is no longer open goes back: that Timer pauses, keeping the editing time (a plain pause, which never auto-completes).
  2. A task Timer running → nothing changes.
  3. In a task's editor → that task borrows the clock (`user_state.lent_task_id`): its Timer runs **without it being Selected**, taking all of Between Time, the same as a Start would. This applies even when another task is Selected but paused. Editing the Selected Task just resumes it.
  4. Otherwise the Selected Task's Timer resumes, or, with nothing Selected, Between Time runs (a paused bank kept).
- **Leaving the editor gives the clock back**: Between Time starts again from 0, or the paused Selected Task resumes. Done or Snooze of the lent task returns it too. An explicit Start ends the loan, selecting the task as usual.
- **The lent task owns the clock while lent.** `settleClockTx` treats it as the owner ahead of the Selected Task. The Lock Screen Timer shows it, and its control pauses or resumes it.
- **Pause holds until the next interaction**, not the next task action. The tap on Pause itself finds the clock running (the keeper acts on touch-down, before the control fires), so it pauses. Any later tap, key press or return to the app restarts the clock. A Snooze pressed while paused therefore finds the clock running and flows.
- **Writes from MCP / AI tools start no clock** (`withoutClock`). They aren't the user using the app. A running clock that loses its task still carries on as Between Time, and nothing paused is resumed. The lock-screen control and the user's other devices still count.
- `settleClockTx` stays the safety net for task actions, from any device or entry point.

## Amendment 2026-12-26: a Pause holds until you act

"Pause holds until the next interaction" was too loose: a bare Cmd key, Cmd-click, Cmd-Tab, arrow-key scrolling, the start of a scroll on the phone, returning to the tab, or navigating into an editor all restarted a clock the user had just paused. Raw input can't tell "came back to work" from "touched the app". The keeper treated two different situations the same:

1. **The clock is off by accident**: after a Clear, after an editor hands back its clock, on first open, after a delete. Nobody chose the gap, so any interaction fills it. This is still the keeper's job.
2. **The clock is off on purpose**: the user pressed Pause. Only a deliberate action ends that.

So:

- **A Pause is recorded** (`user_state.clock_paused_at`): set by Pause on a task Timer (the Lock Screen control included, and a pause-at-target auto-complete) or on Between Time. It's cleared whenever a clock starts: a task action through `settleClockTx`, Start or Resume on a task, Resume on Between Time, a Return. Under `withoutClock` (MCP / AI tools) a paused clock stays paused, so the Pause stands.
- **While paused, the keeper starts nothing.** `planClock` takes `paused`. While paused it can only give back a clock lent to an editor that has since closed. It never resumes the Selected Task, never starts Between Time, and **never lends the clock to an editor**: opening a task's editor while paused is navigation, not intent. Saving an edit is a task action and resumes the clock.
- **What ends a Pause is the explicit list:** every task action already calling `settleClockTx` (Done, Snooze, Wake, Delete, Return, an edit or subtask tick, an Undo), **creating a task** (newly a task action: `createTask` now settles the clock too), and Start or Resume on a Timer or Between Time.
- **It holds across devices.** The flag lives on the server and rides the selection poll (`clockPausedAt`). A device whose cache hasn't seen the Pause may still send a keep, and the server's `keepClock` reads the flag and does nothing.
- **What it costs:** after a Pause, time spent only browsing (no task action, no Resume) isn't counted. The tap on Pause no longer needs to beat the keeper: the keeper still acts on touch-down, finds the clock running and does nothing.

Supersedes the "Pause holds until the next interaction" bullet of the amendment above.
