// The clock keeper (ADR-0009, "a clock runs while you use the app"): which
// clock should run right now — a task timer or Between Time. One pure
// decision shared by the server (keepClock, authoritative) and the client
// (the root-mounted keeper's optimistic prediction), so both agree.
//
// Rules, in order:
// 1. The clock is lent to the task whose editor is open. Leaving that editor
//    (or opening another task's) gives the clock back: the lent timer pauses.
// 2. A task timer already running is never switched to another task — only
//    an explicit Start does that.
// 3. In a task's editor, that task's timer runs: lent to it (not Selected),
//    taking any Between Time. Editing the Selected Task just resumes it.
// 4. Otherwise the Selected Task's timer resumes, or — nothing Selected —
//    Between Time runs.
// A clock already running is left exactly as it is. A Pause the user made
// (`paused`) holds: the keeper then only gives back a lent clock and starts
// nothing — no resume, no Between Time, no loan to an editor. Only an
// explicit action ends a Pause (a task action through settleClockTx, Start,
// Resume); the keeper fills only gaps nobody chose.

export type ClockState = {
  selectedTaskId: string | null;
  lentTaskId: string | null;
  // The task whose editor is open on this device, if any.
  editingTaskId: string | null;
  betweenRunning: boolean;
  // The user paused the clock and nothing has resumed it since.
  paused: boolean;
  // Timer rows (Child→Keeper resolved) currently running.
  runningTimerIds: readonly string[];
  // Resolve a task id to the row holding its timer (a Child's Keeper).
  // Unknown ids resolve to themselves.
  timerIdOf: (taskId: string) => string;
};

export type ClockPlan = {
  // Pause the lent task's timer and clear the loan first.
  returnLent: boolean;
  then:
    | { kind: "none" }
    | { kind: "lend"; taskId: string }
    | { kind: "resume"; taskId: string }
    | { kind: "between" };
};

export function planClock(s: ClockState): ClockPlan {
  const returnLent = !!s.lentTaskId && s.lentTaskId !== s.editingTaskId;
  const returned = returnLent ? s.timerIdOf(s.lentTaskId!) : null;
  const running = s.runningTimerIds.filter((id) => id !== returned);
  if (running.length > 0 || s.paused) {
    return { returnLent, then: { kind: "none" } };
  }
  const editing = s.editingTaskId;
  if (editing && editing !== s.selectedTaskId) {
    return { returnLent, then: { kind: "lend", taskId: editing } };
  }
  if (s.selectedTaskId) {
    return { returnLent, then: { kind: "resume", taskId: s.selectedTaskId } };
  }
  return {
    returnLent,
    then: s.betweenRunning ? { kind: "none" } : { kind: "between" },
  };
}

export const planIsNoop = (p: ClockPlan) =>
  !p.returnLent && p.then.kind === "none";

// The editor route on either platform: /tasks/<id>/edit.
export function editingTaskIdFromPath(path: string): string | null {
  const m = /^\/tasks\/([^/]+)\/edit\/?$/.exec(path);
  return m ? decodeURIComponent(m[1]) : null;
}
