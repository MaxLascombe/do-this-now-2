import {
  onlineManager,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

import type {
  ApiClient,
  AutoCompletion,
  ProgressTodayResult,
  SelectionResult,
  TimerAction,
  TimerResult,
} from "./api-client";
import { useApi } from "./api-client";
import {
  EMPTY_BETWEEN,
  applyBetweenAction,
  betweenSeconds,
  type BetweenAction,
  type BetweenState,
} from "./between";
import {
  filterJumpBackItems,
  freshestCopy,
  jumpBackTimer,
  pushRecentItem,
  toJumpBackItem,
  visibleJumpBack,
} from "./jump-back";
import { isSnoozed, showsInTopTasks, sortTasks } from "./task-sorting";
import {
  completeTaskTransition,
  completionEndsTask,
  snoozeTaskTransition,
} from "./task-transitions";
import { completesWhenStopped, currentTimerSeconds } from "./timer-utils";
import { HOUR_MS } from "./time";
import { planClock, planIsNoop } from "./clock";
import type { ClockPlan } from "./clock";
import { linkOf, resolveLink, UNCLASSIFIED } from "./goals";
import type { Goal, GoalUpdate } from "./goals";
import { taskToInput } from "./task-input";
import { undoRef, useUndo } from "./undo";
import type { TaskInput } from "./task-input";
import type { UserSettings } from "./settings";
import type { Task } from "./types";

export const taskKeys = {
  all: ["tasks"] as const,
  top: ["tasks", "top"] as const,
  list: ["tasks", "all"] as const,
  one: (id: string) => ["tasks", "get", id] as const,
};
export const selectionKey = ["selection"] as const;
export const historyKey = (date: string) => ["history", date] as const;
export const progressTodayKey = ["progresstoday"] as const;
export const progressRecapKey = ["progressrecap"] as const;
export const goalsKey = ["goals"] as const;
// Under goalsKey, so whatever refreshes the goals refreshes their time.
export const goalTimeKey = ["goals", "time"] as const;
export const settingsKey = ["settings"] as const;
export const statsKey = ["stats"] as const;
export const snoozeBaselineKey = ["stats", "snoozeBaseline"] as const;

// Offline support (feature 10, 2026-07-21 plan): every task mutation gets a
// stable key so mutations paused while offline — and persisted across a cold
// start — can replay through defaults registered at client construction.
export const taskMutationKeys = {
  complete: ["tasks", "complete"] as const,
  snooze: ["tasks", "snooze"] as const,
  unsnooze: ["tasks", "unsnooze"] as const,
  snoozeMany: ["tasks", "snooze-many"] as const,
  update: ["tasks", "update"] as const,
  create: ["tasks", "create"] as const,
  delete: ["tasks", "delete"] as const,
};

// True while the runtime believes the network is reachable. Web wires this
// to the browser events automatically; mobile feeds it from NetInfo.
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    (cb) => onlineManager.subscribe(cb),
    () => onlineManager.isOnline(),
    () => true,
  );
}

// How many mutations are queued waiting for the network to come back.
export function usePendingMutationCount(): number {
  const paused = useMutationState({
    filters: { status: "pending" },
    select: (m) => m.state.isPaused,
  });
  return paused.filter(Boolean).length;
}

// Register replayable mutationFns for the offline queue (mirrors the timer's
// registration). Only rehydrated/paused mutations use these — live calls
// carry their own fn from the hook.
export function registerOfflineMutationDefaults(
  qc: QueryClient,
  api: ApiClient,
) {
  // Replays can move the selection and Between Time too (settleClockTx).
  const settle = { onSettled: () => invalidateTaskAndSelection(qc) };
  qc.setMutationDefaults(taskMutationKeys.complete, {
    mutationFn: (vars: CompleteVars) => {
      const { id, countMeasurement, flow } = normalizeComplete(vars);
      return api.tasks.complete(id, { countMeasurement, flow });
    },
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.snooze, {
    mutationFn: (vars: SnoozeVars) =>
      api.tasks.snooze(vars.id, {
        allSubtasks: vars.allSubtasks ?? false,
        flow: vars.flow,
      }),
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.unsnooze, {
    mutationFn: (id: string) => api.tasks.unsnooze(id),
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.snoozeMany, {
    mutationFn: (ids: string[]) => api.tasks.snoozeMany(ids),
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.update, {
    mutationFn: ({ id, input }: { id: string; input: TaskInput }) =>
      api.tasks.update(id, input),
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.create, {
    mutationFn: (input: TaskInput) => api.tasks.create(input),
    ...settle,
  });
  qc.setMutationDefaults(taskMutationKeys.delete, {
    mutationFn: (id: string) => api.tasks.delete(id),
    ...settle,
  });
}

export const invalidateTaskCaches = (qc: QueryClient) => {
  // Prefix-match: invalidates taskKeys.top, taskKeys.list, and every
  // taskKeys.one(id) in one call.
  qc.invalidateQueries({ queryKey: taskKeys.all });
  qc.invalidateQueries({ queryKey: progressTodayKey });
};

// Task mutations that can move the selection or Between Time server-side
// (flow, delete conserving time) also refresh the selection.
const invalidateTaskAndSelection = (qc: QueryClient) => {
  invalidateTaskCaches(qc);
  qc.invalidateQueries({ queryKey: selectionKey });
};

// A server-side auto-complete (Pause, Return, task switch) is undoable like a Done.
function pushAutoCompleteUndo(
  qc: QueryClient,
  api: ApiClient,
  done: AutoCompletion | undefined,
) {
  if (!done) return;
  undoRef.current.push({
    label: `Done '${done.title}'`,
    run: async () => {
      await api.history.undo(done.historyId);
      invalidateTaskAndSelection(qc);
    },
  });
}

// The clock owner's timer row (Child→Keeper), as the cache has it: the task
// the clock is lent to (its editor is open), else the Selected Task.
function cachedSelectedTimer(
  qc: QueryClient,
  selection: SelectionResult | undefined,
): Task | undefined {
  const get = (id: string) =>
    qc.getQueryData<Task>(taskKeys.one(id)) ?? findTaskInCaches(qc, id);
  const ownerId = selection?.lentTaskId ?? selection?.selectedTaskId;
  const selected = ownerId ? get(ownerId) : undefined;
  return selected?.timekeeperId ? get(selected.timekeeperId) : selected;
}

// Is the clock running for `id` per the cache — its resolved (Child→Keeper)
// timer? Decides whether a Focus View Snooze flows (ADR-0009).
function cachedClockRunning(qc: QueryClient, id: string): boolean {
  const get = (x: string) =>
    qc.getQueryData<Task>(taskKeys.one(x)) ?? findTaskInCaches(qc, x);
  const task = get(id);
  const timer = task?.timekeeperId ? get(task.timekeeperId) : task;
  return timer?.timerStartedAt != null;
}

// Write Between Time into the selection cache (optimistic updates).
function setBetweenInCache(qc: QueryClient, between: BetweenState) {
  qc.setQueryData<SelectionResult>(selectionKey, (prev) => ({
    selectedTaskId: prev?.selectedTaskId ?? null,
    ...prev,
    between,
  }));
}

// Record (an ISO time) or end (null) a Pause in the selection cache, as the
// server does (ADR-0009, "a Pause holds until you act").
function setClockPausedInCache(qc: QueryClient, at: string | null) {
  qc.setQueryData<SelectionResult>(selectionKey, (prev) =>
    prev && (prev.clockPausedAt ?? null) !== at
      ? { ...prev, clockPausedAt: at }
      : prev,
  );
}

// Optimistic helpers ----------------------------------------------------
// complete/snooze/delete update the active lists right now. Completing a
// repeating task keeps it in place at its next due date (re-sorted); a
// one-shot completion, a task-scope snooze, and delete remove it. The
// onSettled refetch reconciles the exact server state either way.
//
// useCompleteTask additionally bumps progressToday.done by the task's
// timeFrame so the progress bar moves at the same instant the row
// vanishes — without it the bar lagged a full refetch round-trip behind.

type OptimisticSnapshot = {
  prevTop: Task[] | undefined;
  prevList: Task[] | undefined;
  prevProgress?: ProgressTodayResult | undefined;
  // Captured when an update needs to rollback the single-task cache too.
  prevOne?: { id: string; value: Task | undefined };
};

// The all-tasks list is often unobserved on Home and can be stale; prefer the most recently written cache.
function findTaskInCaches(qc: QueryClient, id: string): Task | undefined {
  const inList = qc
    .getQueryData<Task[]>(taskKeys.list)
    ?.find((t) => t.id === id);
  const inTop = qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => t.id === id);
  if (!inList || !inTop) return inTop ?? inList;
  const writtenAt = (key: readonly unknown[]) =>
    qc.getQueryState(key)?.dataUpdatedAt ?? 0;
  return writtenAt(taskKeys.list) > writtenAt(taskKeys.top) ? inList : inTop;
}

// Write the Selected Task pointer into the selection cache without losing Jump
// Back In. Selecting also mirrors the server's push: the task moves to the
// head of the recents, so the task just left surfaces first in the panel.
function setSelectedInCache(qc: QueryClient, id: string | null) {
  qc.setQueryData<SelectionResult>(selectionKey, (prev) => {
    if (!id) return { ...prev, selectedTaskId: null };
    const t =
      qc.getQueryData<Task>(taskKeys.one(id)) ?? findTaskInCaches(qc, id);
    const item = t ? toJumpBackItem(t) : undefined;
    return {
      ...prev,
      selectedTaskId: id,
      jumpBack: pushRecentItem(prev?.jumpBack, id, item),
    };
  });
}

// What settleClockInCache changed, for rollback (rollbackClock).
export type ClockSnap = {
  prevSelection?: SelectionResult;
  prevTop?: Task[];
  prevList?: Task[];
  prevOnes: PrevOne[];
};

// The optimistic twin of the server's settleClockTx (the clock-keeps-running
// rule, ADR-0009), applied to the caches after a task action so Home never
// shows "no timer" until the echo lands. `leaveIds`: tasks the action takes
// out of the active list — if one is Selected the pointer clears now, as the
// server clears it. A task Selected → its (Child→Keeper) timer runs, resumed
// if paused, and every other cached timer banks. Nothing Selected → Between
// Time runs (resuming a paused bank) and every cached task timer banks;
// `seconds` seeds it (a deleted Selected Task's banked time). A clock already
// running is left exactly as it is. Call it after the action's own optimistic writes (and
// after a flow's pointer prediction).
export function settleClockInCache(
  qc: QueryClient,
  {
    leaveIds = [],
    seconds = 0,
  }: { leaveIds?: readonly string[]; seconds?: number } = {},
): ClockSnap {
  const prevSelection = qc.getQueryData<SelectionResult>(selectionKey);
  // No selection cache yet: nothing to predict against; the echo fills it.
  if (!prevSelection) return { prevOnes: [] };
  // A task action ends any Pause: a clock runs again.
  setClockPausedInCache(qc, null);
  const selectedId = prevSelection.selectedTaskId;
  if (selectedId && leaveIds.includes(selectedId)) {
    setSelectedInCache(qc, null);
    // A poll in flight predates the action; don't let it restore the pointer.
    void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
  }
  const lentId = prevSelection.lentTaskId;
  if (lentId && leaveIds.includes(lentId)) {
    // A clock lent to a task that just left goes back (as on the server).
    qc.setQueryData<SelectionResult>(selectionKey, (p) =>
      p ? { ...p, lentTaskId: null } : p,
    );
  }
  const selection = qc.getQueryData<SelectionResult>(selectionKey);
  const selected = !!(selection?.lentTaskId ?? selection?.selectedTaskId);
  const between = prevSelection.between ?? EMPTY_BETWEEN;
  const at = new Date();
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  if (selected) {
    // Start the Selected Task's timer before banking any other, so no
    // intermediate cache state shows every clock stopped. Left alone when
    // its row isn't cached: guessing could stop the one that should run.
    const timer = cachedSelectedTimer(qc, selection);
    if (!timer) return { prevSelection, prevTop, prevList, prevOnes: [] };
    const iso = at.toISOString();
    const started = timer.timerStartedAt
      ? []
      : patchTimersInCache(
          qc,
          (t) =>
            t.id === timer.id && !t.timerStartedAt
              ? applyClientTimerAction(t, { kind: "start", at: iso })
              : t,
          timer,
        );
    const banked = patchTimersInCache(qc, (t) =>
      t.id !== timer.id && t.timerStartedAt
        ? applyClientTimerAction(t, { kind: "pause", at: iso })
        : t,
    );
    if (seconds > 0) {
      setBetweenInCache(qc, {
        startedAt: between.startedAt,
        accumulatedSeconds: Math.max(0, between.accumulatedSeconds + seconds),
      });
    }
    return {
      prevSelection,
      prevTop,
      prevList,
      prevOnes: [...started, ...banked],
    };
  }
  // Start Between Time before banking the task timers, so no intermediate
  // cache state shows every clock stopped.
  setBetweenInCache(qc, {
    startedAt: between.startedAt ?? at,
    accumulatedSeconds: Math.max(0, between.accumulatedSeconds + seconds),
  });
  const prevOnes = patchTimersInCache(qc, (t) =>
    t.timerStartedAt
      ? applyClientTimerAction(t, { kind: "pause", at: at.toISOString() })
      : t,
  );
  return { prevSelection, prevTop, prevList, prevOnes };
}

// Undo settleClockInCache. It is the newest write of an optimistic action, so
// roll it back first; the action's own (older) snapshots then land on top.
export function rollbackClock(qc: QueryClient, snap: ClockSnap | undefined) {
  if (!snap) return;
  for (const one of [...snap.prevOnes].reverse()) {
    qc.setQueryData(taskKeys.one(one.id), one.value);
  }
  if (snap.prevTop !== undefined) qc.setQueryData(taskKeys.top, snap.prevTop);
  if (snap.prevList !== undefined)
    qc.setQueryData(taskKeys.list, snap.prevList);
  if (snap.prevSelection !== undefined)
    qc.setQueryData(selectionKey, snap.prevSelection);
}

async function optimisticRemove(
  qc: QueryClient,
  id: string,
): Promise<OptimisticSnapshot> {
  await qc.cancelQueries({ queryKey: taskKeys.all });
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const remove = (xs: Task[] | undefined) => xs?.filter((t) => t.id !== id);
  qc.setQueryData<Task[]>(taskKeys.top, remove);
  qc.setQueryData<Task[]>(taskKeys.list, remove);
  return { prevTop, prevList };
}

// The server's top query omits tasks that can't be done early until their
// due date; mirror that whenever a top-cache write may have pushed a task's
// due date past today (e.g. completing a repeating task), so the row
// vanishes now instead of on the next refetch.
const dropHiddenFromTop =
  (
    write: (xs: Task[] | undefined) => Task[] | undefined,
    today: Date,
    horizonDays: number,
  ) =>
  (xs: Task[] | undefined) =>
    write(xs)?.filter((t) => showsInTopTasks(t, today, horizonDays));

function replaceTaskInCaches(
  qc: QueryClient,
  id: string,
  nextTask: Task,
  reSort = false,
): Promise<OptimisticSnapshot> {
  return updateTaskInCaches(qc, id, () => nextTask, reSort);
}

// Rewrite task `id` in each active list from that list's own copy.
async function updateTaskInCaches(
  qc: QueryClient,
  id: string,
  update: (copy: Task) => Task,
  reSort = false,
): Promise<OptimisticSnapshot> {
  await qc.cancelQueries({ queryKey: taskKeys.all });
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const replace = (xs: Task[] | undefined) => {
    if (!xs) return xs;
    const out = xs.map((t) => (t.id === id ? update(t) : t));
    if (reSort) sortTasks(out, today);
    return out;
  };
  const horizonDays =
    qc.getQueryData<ProgressTodayResult>(progressTodayKey)?.horizonDays ?? 14;
  qc.setQueryData<Task[]>(
    taskKeys.top,
    dropHiddenFromTop(replace, today, horizonDays),
  );
  qc.setQueryData<Task[]>(taskKeys.list, replace);
  return { prevTop, prevList };
}

// Bump today's progress by `minutes`, mirroring the server crediting the
// finished session, so the bar moves the instant the row settles.
async function bumpProgressDone(
  qc: QueryClient,
  minutes: number,
  finishedId: string,
): Promise<ProgressTodayResult | undefined> {
  await qc.cancelQueries({ queryKey: progressTodayKey });
  const prevProgress = qc.getQueryData<ProgressTodayResult>(progressTodayKey);
  if (prevProgress) {
    qc.setQueryData<ProgressTodayResult>(progressTodayKey, {
      ...prevProgress,
      done: prevProgress.done + minutes,
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- persisted caches predate this field
      timers: (prevProgress.timers ?? []).filter(
        (t) => t.taskId !== finishedId,
      ),
    });
  }
  return prevProgress;
}

async function optimisticComplete(
  qc: QueryClient,
  id: string,
): Promise<OptimisticSnapshot> {
  const task = findTaskInCaches(qc, id);
  if (!task) return optimisticRemove(qc, id);

  const now = new Date();
  const transition = completeTaskTransition(task, now);

  if (transition.kind === "advance-subtask") {
    // Mirror the server: if completing this subtask leaves the whole task
    // snoozed, bank the running timer so the chip stops ticking immediately.
    const next =
      task.timerStartedAt && isSnoozed(transition.nextTask)
        ? {
            ...transition.nextTask,
            timerStartedAt: null,
            timerAccumulatedSeconds: currentTimerSeconds(task, now),
          }
        : transition.nextTask;
    return replaceTaskInCaches(qc, id, next);
  }

  // A repeating task never leaves the active lists — it comes back on its
  // next due date. Replace it with the rescheduled row (timer reset) and
  // re-sort with the shared comparator so it slides into its new slot in
  // place, instead of vanishing until the refetch lands. Unless the
  // completion ends its series (Repeat until — e.g. a fixed catch-up that
  // runs past the until date): then it goes, like a one-off.
  if (
    transition.kind === "finish-and-reschedule" &&
    !completionEndsTask(task, now)
  ) {
    const next: Task = {
      ...transition.nextTask,
      timerStartedAt: null,
      timerAccumulatedSeconds: 0,
    };
    const snap = await replaceTaskInCaches(qc, id, next, true);
    const prevProgress = await bumpProgressDone(qc, task.timeFrame ?? 0, id);
    return { ...snap, prevProgress };
  }

  // finish-and-delete: a one-shot task is done for good — drop it.
  const snap = await optimisticRemove(qc, id);
  const prevProgress = await bumpProgressDone(qc, task.timeFrame ?? 0, id);
  return { ...snap, prevProgress };
}

async function optimisticSnooze(
  qc: QueryClient,
  id: string,
  allSubtasks: boolean,
): Promise<OptimisticSnapshot> {
  const task = findTaskInCaches(qc, id);
  if (!task) return optimisticRemove(qc, id);

  const now = new Date();
  const transition = snoozeTaskTransition(task, allSubtasks, now);
  if (transition.scope === "task") return optimisticRemove(qc, id);
  // Snooze the step on each cached copy in place, rather than writing one
  // copy everywhere: the copies can disagree (see findTaskInCaches), and a
  // subtask snooze must leave every copy's snoozeCount exactly as it was.
  return updateTaskInCaches(qc, id, (copy) => {
    const t = snoozeTaskTransition(copy, allSubtasks, now);
    if (t.scope !== "subtask") return copy;
    // Mirror the server: if snoozing this subtask leaves the whole task
    // snoozed, bank the running timer so the chip stops ticking immediately.
    return copy.timerStartedAt && isSnoozed(t.nextTask)
      ? {
          ...t.nextTask,
          timerStartedAt: null,
          timerAccumulatedSeconds: currentTimerSeconds(copy, now),
        }
      : t.nextTask;
  });
}

// Whole-task snooze for a batch (the "snooze this task and everything after
// it" action): stamp each targeted row an hour out, bank any running timer,
// and re-sort so they sink below the still-active tasks right away.
async function optimisticSnoozeMany(
  qc: QueryClient,
  ids: string[],
): Promise<OptimisticSnapshot> {
  await qc.cancelQueries({ queryKey: taskKeys.all });
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const idSet = new Set(ids);
  const now = new Date();
  const snooze = new Date(now.getTime() + HOUR_MS).toISOString();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const apply = (xs: Task[] | undefined) => {
    if (!xs) return xs;
    const out = xs.map((t) => {
      if (!idSet.has(t.id)) return t;
      const banked = t.timerStartedAt
        ? {
            timerStartedAt: null,
            timerAccumulatedSeconds: currentTimerSeconds(t, now),
          }
        : {};
      const snoozeCount = (t.snoozeCount ?? 0) + 1;
      return { ...t, snooze, snoozeCount, ...banked, updatedAt: now };
    });
    sortTasks(out, today);
    return out;
  };
  qc.setQueryData<Task[]>(taskKeys.top, apply);
  qc.setQueryData<Task[]>(taskKeys.list, apply);
  return { prevTop, prevList };
}

// userId borrowed from a cached task; '' fallback is harmless — onSettled refetch swaps in the real row.
function makeOptimisticTask(input: TaskInput, userId: string): Task {
  const now = new Date();
  return {
    id: `optimistic-${Math.random().toString(36).slice(2, 11)}`,
    userId,
    title: input.title,
    emoji: input.emoji,
    due: input.due,
    dueTime: input.dueTime,
    strictDeadline: input.strictDeadline,
    canDoEarly: input.canDoEarly,
    repeat: input.repeat,
    repeatInterval: input.repeatInterval,
    repeatUnit: input.repeatUnit,
    repeatWeekdays: input.repeatWeekdays,
    timeFrame: input.timeFrame,
    timekeeperId: input.timekeeperId ?? null,
    timeframeType: input.timeframeType ?? "fluid",
    rolling: input.rolling ?? false,
    repeatExceptions: input.repeatExceptions ?? [],
    ...resolveLink(input, UNCLASSIFIED),
    timerStartedAt: null,
    timerAccumulatedSeconds: 0,
    measurementCount: 0,
    snooze: null,
    snoozeCount: 0,
    subtasks: input.subtasks,
    createdAt: now,
    updatedAt: now,
  };
}

async function optimisticCreate(
  qc: QueryClient,
  input: TaskInput,
): Promise<OptimisticSnapshot> {
  await qc.cancelQueries({ queryKey: taskKeys.all });
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);

  const userId = prevTop?.[0]?.userId ?? prevList?.[0]?.userId ?? "";
  const optimistic = makeOptimisticTask(input, userId);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const insertSorted = (xs: Task[] | undefined) => {
    if (!xs) return xs;
    const next = [...xs, optimistic];
    sortTasks(next, today);
    return next;
  };
  const horizonDays =
    qc.getQueryData<ProgressTodayResult>(progressTodayKey)?.horizonDays ?? 14;
  qc.setQueryData<Task[]>(
    taskKeys.top,
    dropHiddenFromTop(insertSorted, today, horizonDays),
  );
  qc.setQueryData<Task[]>(taskKeys.list, insertSorted);

  return { prevTop, prevList };
}

async function optimisticUpdate(
  qc: QueryClient,
  id: string,
  input: TaskInput,
): Promise<OptimisticSnapshot> {
  await qc.cancelQueries({ queryKey: taskKeys.all });
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const prevOne = qc.getQueryData<Task>(taskKeys.one(id));

  const existing = prevOne ?? findTaskInCaches(qc, id);
  if (!existing) return { prevTop, prevList, prevOne: { id, value: prevOne } };

  const next: Task = {
    ...existing,
    ...input,
    ...resolveLink(input, linkOf(existing)),
    updatedAt: new Date(),
  };

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  // Sort-affecting fields (due, repeat, strictDeadline, timeFrame) may
  // have changed; just re-sort unconditionally — cheap vs the network rtt.
  const replaceSorted = (xs: Task[] | undefined) => {
    if (!xs) return xs;
    const out = xs.map((t) => (t.id === id ? next : t));
    sortTasks(out, today);
    return out;
  };
  const horizonDays =
    qc.getQueryData<ProgressTodayResult>(progressTodayKey)?.horizonDays ?? 14;
  qc.setQueryData<Task[]>(
    taskKeys.top,
    dropHiddenFromTop(replaceSorted, today, horizonDays),
  );
  qc.setQueryData<Task[]>(taskKeys.list, replaceSorted);
  qc.setQueryData<Task>(taskKeys.one(id), next);

  return { prevTop, prevList, prevOne: { id, value: prevOne } };
}

function rollback(qc: QueryClient, snap: OptimisticSnapshot | undefined) {
  if (!snap) return;
  if (snap.prevTop !== undefined) qc.setQueryData(taskKeys.top, snap.prevTop);
  if (snap.prevList !== undefined)
    qc.setQueryData(taskKeys.list, snap.prevList);
  if (snap.prevProgress !== undefined)
    qc.setQueryData(progressTodayKey, snap.prevProgress);
  if (snap.prevOne)
    qc.setQueryData(taskKeys.one(snap.prevOne.id), snap.prevOne.value);
}

// ----------------------------------------------------------------------

type EnabledOpts = { enabled?: boolean };

const BASELINE_SYNC_INTERVAL_MS = 10_000;
const ACTIVE_SYNC_INTERVAL_MS = 3_000;
const listSyncInterval = (data: Task[] | undefined): number =>
  data?.some((t) => t.timerStartedAt !== null)
    ? ACTIVE_SYNC_INTERVAL_MS
    : BASELINE_SYNC_INTERVAL_MS;
const oneSyncInterval = (data: Task | undefined): number =>
  data?.timerStartedAt ? ACTIVE_SYNC_INTERVAL_MS : BASELINE_SYNC_INTERVAL_MS;

// The authoritative cross-device Selected Task pointer. Polls aggressively —
// even on a backgrounded tab and always on focus, bypassing the default stale
// window — so every device converges on the current selection within ~3s.
export function useSelection() {
  const api = useApi();
  return useQuery({
    queryKey: selectionKey,
    queryFn: () => api.selection.get(),
    refetchInterval: ACTIVE_SYNC_INTERVAL_MS,
    refetchIntervalInBackground: true,
    // Cross-device convergence rides on the interval poll and the always-on
    // focus refetch, not on refetch-on-mount. Keeping data fresh for one poll
    // period stops a mount (e.g. navigating Home right after pressing Start)
    // from firing a GET that races the not-yet-committed start and overwrites
    // the optimistic pointer with a stale null.
    staleTime: ACTIVE_SYNC_INTERVAL_MS,
    refetchOnWindowFocus: "always",
  });
}

// Jump Back In: up to three recently Selected tasks, minus the current one
// and minus `onPageIds` (tasks already shown on the page, e.g. the Top Tasks).
// Rides on the selection poll, so it converges across devices with it.
//
// The same Top Tasks visibility rule the server applies is re-applied here to
// every item whose task is cached, so the optimistic list (built on select,
// between polls) never flashes a task the Top Tasks would hide.
export function useJumpBack(onPageIds: readonly string[] = []) {
  const selection = useSelection();
  const qc = useQueryClient();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Unknown horizon → no Counting gate client-side (never hide more than the
  // server); the server's filtered list still applies it.
  const horizonDays =
    qc.getQueryData<ProgressTodayResult>(progressTodayKey)?.horizonDays ??
    Infinity;
  // Every cached copy of a task: the per-task one can be hours stale (no
  // observer once the task isn't Selected), so read the freshest.
  const copies = (id: string) => [
    qc.getQueryData<Task>(taskKeys.one(id)),
    qc.getQueryData<Task[]>(taskKeys.list)?.find((t) => t.id === id),
    qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => t.id === id),
  ];
  const lookup = (id: string) => freshestCopy(copies(id));
  const items = filterJumpBackItems(
    selection.data?.jumpBack,
    lookup,
    today,
    horizonDays,
  );
  // Freshest timer per item for the "spent" chip (cached task wins).
  return visibleJumpBack(items, selection.data?.selectedTaskId, onPageIds).map(
    (i) => ({ ...i, ...jumpBackTimer(i, ...copies(i.id)) }),
  );
}

type UnselectCtx = {
  prev?: SelectionResult;
  // Rolls back the optimistic auto-complete if the unselect itself fails.
  completeSnap?: OptimisticSnapshot;
  // Between Time started and the left timer banked (settleClockInCache).
  clock?: ClockSnap;
};

// Pause one task's timer in every cache it sits in — the top and full lists
// and its per-task cache — banking the elapsed time as of `at`. Returns what
// was there before, for rollback.
export function bankTimerInCaches(
  qc: QueryClient,
  id: string,
  at: Date,
): OptimisticSnapshot & { prevOnes: PrevOne[] } {
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const prevOnes = patchTimersInCache(qc, (t) =>
    t.id === id && t.timerStartedAt
      ? applyClientTimerAction(t, { kind: "pause", at: at.toISOString() })
      : t,
  );
  return { prevTop, prevList, prevOnes };
}

// Return's optimistic half (exported for tests): drop the pointer, settle the
// clock, mirror a server-side auto-complete.
export async function optimisticUnselect(
  qc: QueryClient,
): Promise<UnselectCtx> {
  await qc.cancelQueries({ queryKey: selectionKey });
  const prev = qc.getQueryData<SelectionResult>(selectionKey);
  const timerTask = cachedSelectedTimer(qc, prev);
  const completes = !!timerTask && completesWhenStopped(timerTask, new Date());
  setSelectedInCache(qc, null);
  // Return never stops a running clock (ADR-0009): it carries on as
  // Between Time — which starts after leaving a paused task too
  // (settleClockInCache). Banks the
  // left timer in every cache, the per-task one included: it loses its
  // observer with the Focus View, so the settle invalidation never
  // refetches it, and a copy left running there made the task's Jump
  // Back In chip count wall-clock hours.
  const clock = settleClockInCache(qc);
  const completeSnap = completes
    ? await optimisticComplete(qc, timerTask.id)
    : undefined;
  return { prev, completeSnap, clock };
}

// Return: pause the Selected Task's timer and clear the pointer. Optimistically
// empties selection so the UI drops out of the Focus View immediately.
// The server decides auto-complete (stopTimerTx); this only mirrors it.
export function useUnselect() {
  const qc = useQueryClient();
  const api = useApi();
  return useMutation<SelectionResult, Error, void, UnselectCtx>({
    mutationFn: () => api.selection.unselect(),
    onMutate: () => optimisticUnselect(qc),
    onError: (_e, _v, ctx) => {
      // Newest first: the auto-complete, then the clock, then the pointer.
      if (ctx?.completeSnap) rollback(qc, ctx.completeSnap);
      rollbackClock(qc, ctx?.clock);
      if (ctx?.prev) qc.setQueryData(selectionKey, ctx.prev);
    },
    onSuccess: (res) => pushAutoCompleteUndo(qc, api, res.autoCompleted),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: selectionKey });
      // The Return also paused (and maybe completed) a task — refresh caches,
      // including today's progress so an auto-completed task credits the bar.
      invalidateTaskCaches(qc);
    },
  });
}

// Step out of the Focus View without the Return semantics — no timer pause,
// no auto-complete. Used after a complete/snooze has already taken the task
// out of the active list (the server clears its own pointer in the same
// transaction); this just drops the client pointer so the view exits the
// instant the action fires, instead of waiting on the ~3s selection poll.
export function useExitFocus() {
  const qc = useQueryClient();
  return () => {
    setSelectedInCache(qc, null);
    // Cancel a poll already in flight (it predates the server clearing the
    // pointer) so it can't restore the stale selection. revert:false keeps
    // the cancel from putting the old pointer back.
    void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
  };
}

export function useTopTasks(opts: EnabledOpts = {}) {
  const api = useApi();
  return useQuery({
    queryKey: taskKeys.top,
    queryFn: () => api.tasks.listTop(),
    enabled: opts.enabled ?? true,
    refetchInterval: (q) => listSyncInterval(q.state.data),
  });
}

export function useAllTasks(opts: EnabledOpts = {}) {
  const api = useApi();
  return useQuery({
    queryKey: taskKeys.list,
    queryFn: () => api.tasks.list(),
    enabled: opts.enabled ?? true,
    refetchInterval: (q) => listSyncInterval(q.state.data),
  });
}

export function useTask(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: taskKeys.one(id),
    queryFn: () => api.tasks.get(id),
    enabled: !!id,
    refetchInterval: (q) => oneSyncInterval(q.state.data),
  });
}

// The same task query, for the edit page. Opening a task to edit it always
// pulls the row from the server, even when the cached copy (possibly one
// rehydrated from the persister) is inside the default 5-min stale window:
// it may predate an edit made on another device, by the MCP connector, or
// a subtask the timer ticked off. The cached copy still renders at once.
export function useTaskForEdit(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: taskKeys.one(id),
    queryFn: () => api.tasks.get(id),
    enabled: !!id,
    refetchOnMount: "always",
    refetchInterval: (q) => oneSyncInterval(q.state.data),
  });
}

export function useHistory(date: string) {
  const api = useApi();
  return useQuery({
    queryKey: historyKey(date),
    queryFn: () => api.history.forDate(date),
  });
}

export function useProgressToday() {
  const api = useApi();
  return useQuery({
    queryKey: progressTodayKey,
    queryFn: () => api.progress.today(),
  });
}

export function useProgressRecap() {
  const api = useApi();
  return useQuery({
    queryKey: progressRecapKey,
    queryFn: () => api.progress.recap(),
    // Verdicts only change at day boundaries; an hour of staleness is fine.
    staleTime: HOUR_MS,
  });
}

export function useSettings() {
  const api = useApi();
  return useQuery({
    queryKey: settingsKey,
    queryFn: () => api.settings.get(),
  });
}

export function useUpdateSettings() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UserSettings) => api.settings.update(input),
    onSuccess: (saved) => {
      qc.setQueryData(settingsKey, saved);
      // The Daily Target and pacing both derive from settings.
      void qc.invalidateQueries({ queryKey: progressTodayKey });
    },
  });
}

// Every goal, archived ones included: a task can still be linked to one.
export function useGoals() {
  const api = useApi();
  return useQuery({ queryKey: goalsKey, queryFn: () => api.goals.list() });
}

export function useGoalTime() {
  const api = useApi();
  return useQuery({
    queryKey: goalTimeKey,
    queryFn: () => api.goals.time(),
    // Like the stats: every completion or new link changes it.
    staleTime: 0,
    refetchOnMount: "always",
  });
}

async function patchGoals(
  qc: QueryClient,
  patch: (goals: Goal[]) => Goal[],
): Promise<{ prev: Goal[] | undefined }> {
  await qc.cancelQueries({ queryKey: goalsKey });
  const prev = qc.getQueryData<Goal[]>(goalsKey);
  if (prev) qc.setQueryData<Goal[]>(goalsKey, patch(prev));
  return { prev };
}

export function useCreateGoal() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (name: string) => api.goals.create(name),
    onSuccess: (goal) =>
      qc.setQueryData<Goal[]>(goalsKey, (gs) => gs && [...gs, goal]),
    onSettled: () => qc.invalidateQueries({ queryKey: goalsKey }),
  });
}

// Rename, archive or restore.
export function useUpdateGoal() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationFn: ({ id, ...patch }: GoalUpdate & { id: string }) =>
      api.goals.update(id, patch),
    onMutate: ({ id, ...patch }) =>
      patchGoals(qc, (gs) =>
        gs.map((g) => (g.id === id ? { ...g, ...patch } : g)),
      ),
    onError: (_e, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(goalsKey, ctx.prev);
    },
    onSuccess: (_g, { id, name }, ctx) => {
      const was = ctx?.prev?.find((g) => g.id === id);
      if (!was) return;
      undo.push({
        label: `${name !== undefined ? "Renamed" : was.archived ? "Restored" : "Archived"} '${was.name}'`,
        run: async () => {
          await api.goals.update(id, {
            name: was.name,
            archived: was.archived,
          });
          void qc.invalidateQueries({ queryKey: goalsKey });
        },
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: goalsKey }),
  });
}

// Typical snoozes before done, for the Stuck-task nudge (shared/stuck.ts).
// A median over the whole history barely moves, so an hour's staleness is
// fine and a completion doesn't need to refetch it.
export function useSnoozeBaseline() {
  const api = useApi();
  return useQuery({
    queryKey: snoozeBaselineKey,
    queryFn: () => api.stats.snoozeBaseline(),
    staleTime: HOUR_MS,
  });
}

export function useStats() {
  const api = useApi();
  return useQuery({
    queryKey: statsKey,
    queryFn: () => api.stats.get(),
    // Stats roll up the whole history; users expect them to reflect the
    // latest server state every time they open the page. The default
    // 5-min staleTime + persister means an old payload sticks around
    // across reloads, which hides server-side stats fixes.
    staleTime: 0,
    refetchOnMount: "always",
  });
}

export function useCreateTask() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: taskMutationKeys.create,
    mutationFn: (input: TaskInput) => api.tasks.create(input),
    onMutate: async (input) => {
      const snap = await optimisticCreate(qc, input);
      // Creating a task is a task action: keep a clock running, ending any
      // Pause (ADR-0009).
      const clock = settleClockInCache(qc);
      return { ...snap, clock };
    },
    onError: (_e, _input, ctx) => {
      rollbackClock(qc, ctx?.clock);
      rollback(qc, ctx);
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

export function useUpdateTask() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.update,
    mutationFn: ({ id, input }: { id: string; input: TaskInput }) =>
      api.tasks.update(id, input),
    onMutate: async ({ id, input }) => {
      const prevTask = findTaskInCaches(qc, id);
      const snap = await optimisticUpdate(qc, id, input);
      // An edit is a task action: keep a clock running (ADR-0009).
      const clock = settleClockInCache(qc);
      return { ...snap, prevTask, clock };
    },
    onError: (_e, _vars, ctx) => {
      rollbackClock(qc, ctx?.clock);
      rollback(qc, ctx);
    },
    onSuccess: (_t, vars, ctx) => {
      const prev = ctx?.prevTask;
      if (!prev) return;
      undo.push({
        label: `Edited '${prev.title}'`,
        run: async () => {
          await api.tasks.update(vars.id, taskToInput(prev));
          invalidateTaskAndSelection(qc);
        },
      });
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

// Delete's optimistic half (exported for tests).
export async function optimisticDeleteTask(qc: QueryClient, id: string) {
  const prevTask = findTaskInCaches(qc, id);
  // Deleting the Selected Task conserves its time (ADR-0009): its banked
  // seconds move into Between Time (a Child's are already on its Keeper).
  const selection = qc.getQueryData<SelectionResult>(selectionKey);
  const task = qc.getQueryData<Task>(taskKeys.one(id)) ?? prevTask;
  const seconds =
    selection?.selectedTaskId === id && task && !task.timekeeperId
      ? currentTimerSeconds(task, new Date())
      : 0;
  const snap = await optimisticRemove(qc, id);
  const clock = settleClockInCache(qc, {
    leaveIds: [id],
    seconds,
  });
  return { ...snap, prevTask, clock };
}

export function useDeleteTask() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.delete,
    mutationFn: (id: string) => api.tasks.delete(id),
    onMutate: (id) => optimisticDeleteTask(qc, id),
    onError: (_e, _id, ctx) => {
      rollbackClock(qc, ctx?.clock);
      rollback(qc, ctx);
    },
    onSuccess: (_d, _id, ctx) => {
      const prev = ctx?.prevTask;
      if (!prev) return;
      undo.push({
        label: `Deleted '${prev.title}'`,
        run: async () => {
          await api.tasks.create(taskToInput(prev));
          invalidateTaskCaches(qc);
        },
      });
    },
    // Deleting the Selected Task moves its time into Between Time.
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

// flow: explicit Done in the Focus View — the server hands selection to the
// next Top Task (ADR-0005, server-side since ADR-0009).
export type CompleteVars =
  | string
  | { id: string; countMeasurement?: boolean; flow?: boolean };

function normalizeComplete(v: CompleteVars): {
  id: string;
  countMeasurement?: boolean;
  flow?: boolean;
} {
  return typeof v === "string" ? { id: v } : v;
}

export type SnoozeVars = { id: string; allSubtasks?: boolean; flow?: boolean };

type PrevOne = { id: string; value: Task | undefined };

type CompleteCtx = OptimisticSnapshot & {
  prevTask?: Task;
  prevSelection?: SelectionResult;
  // Per-task caches the predicted flow start touched (top/list are in the snapshot).
  prevOnes?: PrevOne[];
  // The clock-keeps-running prediction (settleClockInCache), applied last.
  clock?: ClockSnap;
  // The Done was predicted to flow (flow asked for, and the task leaves).
  flows?: boolean;
};

// Mirror the server's flow start (it runs the flowed-to task's resolved timer
// in the same transaction as the Done/Snooze): the target runs from now and
// every other running timer banks. Without it the Focus View renders the next
// task paused until the echo lands. A sibling Child of the running Keeper
// resolves to that same row, which is left untouched — the clock flows
// through. Returns the per-task caches written, for rollback.
function patchTimersInCache(
  qc: QueryClient,
  apply: (t: Task) => Task,
  ensure?: Task,
): PrevOne[] {
  const patch = (xs: Task[] | undefined) => xs?.map(apply);
  qc.setQueryData<Task[]>(taskKeys.top, patch);
  qc.setQueryData<Task[]>(taskKeys.list, patch);
  const prevOnes: PrevOne[] = [];
  const write = (id: string, value: Task | undefined, next: Task) => {
    if (next === value) return;
    prevOnes.push({ id, value });
    qc.setQueryData<Task>(taskKeys.one(id), next);
  };
  for (const q of qc.getQueryCache().findAll({ queryKey: ["tasks", "get"] })) {
    const value = q.state.data as Task | undefined;
    if (value) write(value.id, value, apply(value));
  }
  // The Focus View reads a Child's Keeper from its per-task cache.
  if (ensure && !qc.getQueryData<Task>(taskKeys.one(ensure.id))) {
    write(ensure.id, undefined, apply(ensure));
  }
  return prevOnes;
}

// Predict the server's flow target (first unsnoozed Top Task) so Home never
// blinks through the picker — nor through a paused timer when the clock runs.
// Ordered so every intermediate cache state shows a running clock: start the
// target, move the pointer, then bank whatever else was running. The timers
// are left alone when the target row isn't cached: guessing would pause the
// one timer that should keep running.
function flowSelectionInCache(
  qc: QueryClient,
  toNext: boolean,
): PrevOne[] | undefined {
  void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
  const next = toNext
    ? qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => !isSnoozed(t))
    : undefined;
  const get = (x: string) =>
    qc.getQueryData<Task>(taskKeys.one(x)) ?? findTaskInCaches(qc, x);
  const targetId = next ? (next.timekeeperId ?? next.id) : undefined;
  const target = targetId ? get(targetId) : undefined;
  if (!next || !target) {
    setSelectedInCache(qc, next?.id ?? null);
    return undefined;
  }
  const at = new Date().toISOString();
  const started = patchTimersInCache(
    qc,
    (t) =>
      t.id === target.id && !t.timerStartedAt
        ? applyClientTimerAction(t, { kind: "start", at })
        : t,
    target,
  );
  setSelectedInCache(qc, next.id);
  const banked = patchTimersInCache(qc, (t) =>
    t.id !== target.id && t.timerStartedAt
      ? applyClientTimerAction(t, { kind: "pause", at })
      : t,
  );
  return [...started, ...banked];
}

// Does Done take `task` out of the active list? Undefined when not cached.
function completeLeavesActiveList(task: Task | undefined): boolean | undefined {
  if (!task) return undefined;
  const t = completeTaskTransition(task, new Date());
  return t.kind !== "advance-subtask" || isSnoozed(t.nextTask);
}

export async function optimisticCompleteTask(
  qc: QueryClient,
  vars: CompleteVars,
): Promise<CompleteCtx> {
  const { id, flow } = normalizeComplete(vars);
  const prevTask = findTaskInCaches(qc, id);
  // A full completion — or a subtask Done that leaves only snoozed subtasks,
  // snoozing the task away — takes the task out of the active list, so the
  // server unselects it. Uncached task: assume a full completion.
  const leaves = completeLeavesActiveList(prevTask);
  // A flowing Done flows only when the task leaves (as on the server): a
  // step Done that snoozes the task away flows like a whole-task Snooze; one
  // that keeps the task active stays put.
  const flows = !!flow && leaves !== false;
  const prevSelection = flows
    ? qc.getQueryData<SelectionResult>(selectionKey)
    : undefined;
  const snap = await optimisticComplete(qc, id);
  const prevOnes = flows ? flowSelectionInCache(qc, true) : undefined;
  // Nothing to flow to and no task running: Between Time (ADR-0009).
  const clock = settleClockInCache(qc, {
    leaveIds: leaves ? [id] : [],
  });
  return { ...snap, prevTask, prevSelection, prevOnes, clock, flows };
}

export function rollbackCompleteTask(
  qc: QueryClient,
  ctx: CompleteCtx | undefined,
) {
  rollbackClock(qc, ctx?.clock);
  rollback(qc, ctx);
  // Newest first, so a cache written twice ends on its oldest value.
  for (const one of [...(ctx?.prevOnes ?? [])].reverse()) {
    qc.setQueryData(taskKeys.one(one.id), one.value);
  }
  if (ctx?.prevSelection) qc.setQueryData(selectionKey, ctx.prevSelection);
}

export function useCompleteTask() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.complete,
    mutationFn: (vars: CompleteVars) => {
      const { id, countMeasurement, flow } = normalizeComplete(vars);
      return api.tasks.complete(id, { countMeasurement, flow });
    },
    onMutate: (vars) => optimisticCompleteTask(qc, vars),
    onError: (_e, _vars, ctx) => rollbackCompleteTask(qc, ctx),
    onSuccess: (data, vars, ctx) => {
      const { flow } = normalizeComplete(vars);
      // Settle the predicted pointer on the server's pick (null: nothing left).
      // A step Done that kept the task active didn't flow: leave it selected.
      if ((ctx?.flows ?? flow) || data.flowedToId) {
        void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
        setSelectedInCache(qc, data.flowedToId ?? null);
      }
      // Global undo: a full completion reverses server-side through its
      // history row — snapshot restored, row deleted, progress re-finalized.
      // Subtask advances (historyId null) are covered by the edit path.
      // A flowed Done undoes the whole thing: the task comes back Selected.
      if (!data.historyId) return;
      const historyId = data.historyId;
      undo.push({
        label: `Done '${ctx?.prevTask?.title ?? "task"}'`,
        run: async () => {
          await api.history.undo(historyId, { reselect: !!flow });
          invalidateTaskAndSelection(qc);
        },
      });
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

type SnoozeCtx = CompleteCtx & { wasRunning: boolean };

export async function optimisticSnoozeTask(
  qc: QueryClient,
  vars: SnoozeVars,
): Promise<SnoozeCtx> {
  const prevTask = findTaskInCaches(qc, vars.id);
  // Read before the optimistic snooze banks it: only a running clock flows (ADR-0009).
  const wasRunning = cachedClockRunning(qc, vars.id);
  const prevSelection = vars.flow
    ? qc.getQueryData<SelectionResult>(selectionKey)
    : undefined;
  // A snooze that pushes the whole task out of the active list unselects it.
  const leaves =
    !!prevTask &&
    isSnoozed(
      snoozeTaskTransition(prevTask, vars.allSubtasks ?? false, new Date())
        .nextTask,
    );
  const snap = await optimisticSnooze(qc, vars.id, vars.allSubtasks ?? false);
  const prevOnes = vars.flow ? flowSelectionInCache(qc, wasRunning) : undefined;
  // No flow (paused, or a row) or nothing to flow to: Between Time runs.
  const clock = settleClockInCache(qc, {
    leaveIds: leaves ? [vars.id] : [],
  });
  return { ...snap, prevTask, prevSelection, prevOnes, wasRunning, clock };
}

export function useSnoozeTask() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.snooze,
    mutationFn: (vars: SnoozeVars) =>
      api.tasks.snooze(vars.id, {
        allSubtasks: vars.allSubtasks ?? false,
        flow: vars.flow,
      }),
    onMutate: (vars) => optimisticSnoozeTask(qc, vars),
    onError: (_e, _vars, ctx) => rollbackCompleteTask(qc, ctx),
    onSuccess: (res, vars, ctx) => {
      if (vars.flow || res.flowedToId) {
        void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
        setSelectedInCache(qc, res.flowedToId ?? null);
      }
      const reselect = !!vars.flow && !!ctx?.wasRunning;
      undo.push({
        label: `Snoozed '${ctx?.prevTask?.title ?? "task"}'`,
        run: async () => {
          await api.tasks.unsnooze(vars.id, { reselect, undo: true });
          invalidateTaskAndSelection(qc);
        },
      });
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

async function optimisticUnsnooze(
  qc: QueryClient,
  id: string,
): Promise<OptimisticSnapshot> {
  const task = findTaskInCaches(qc, id);
  if (!task) return optimisticRemove(qc, id);
  return updateTaskInCaches(qc, id, (copy) => ({
    ...copy,
    snooze: null,
    subtasks: copy.subtasks.map((s) =>
      s.snooze ? { ...s, snooze: undefined } : s,
    ),
  }));
}

export function useUnsnoozeTask() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.unsnooze,
    mutationFn: (id: string) => api.tasks.unsnooze(id),
    onMutate: async (id) => {
      const prevTask = findTaskInCaches(qc, id);
      const snap = await optimisticUnsnooze(qc, id);
      // Wake is a task action: keep a clock running (ADR-0009).
      const clock = settleClockInCache(qc);
      return { ...snap, prevTask, clock };
    },
    onError: (_e, _id, ctx) => {
      rollbackClock(qc, ctx?.clock);
      rollback(qc, ctx);
    },
    onSuccess: (_t, id, ctx) => {
      const prev = ctx?.prevTask;
      if (!prev) return;
      undo.push({
        label: `Woke '${prev.title}'`,
        run: async () => {
          await api.tasks.update(id, taskToInput(prev));
          invalidateTaskAndSelection(qc);
        },
      });
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

export function useSnoozeManyTasks() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation({
    mutationKey: taskMutationKeys.snoozeMany,
    mutationFn: (ids: string[]) => api.tasks.snoozeMany(ids),
    onMutate: async (ids) => {
      const snap = await optimisticSnoozeMany(qc, ids);
      // Snoozing unselects; the clock carries on as Between Time.
      const clock = settleClockInCache(qc, { leaveIds: ids });
      return { ...snap, clock };
    },
    onError: (_e, _ids, ctx) => {
      rollbackClock(qc, ctx?.clock);
      rollback(qc, ctx);
    },
    onSuccess: (res, ids) => {
      undo.push({
        label: `Snoozed ${res.count} task${res.count === 1 ? "" : "s"}`,
        run: async () => {
          await Promise.all(
            ids.map((id) => api.tasks.unsnooze(id, { undo: true })),
          );
          invalidateTaskAndSelection(qc);
        },
      });
    },
    onSettled: () => invalidateTaskAndSelection(qc),
  });
}

// Mutate a task's timer state. The id passed in may be a 0-time-frame
// child; the server resolves it to the effective task (keeper for
// children, self otherwise) and returns the actual updated row. We use
// that to patch both the keeper's `one`-cache and the lists so any UI
// rendering the keeper updates in lockstep.
//
// Optimistic update: best-effort. We look up the target ID client-side
// the same way the server does (child.timekeeperId ?? id) and apply the
// timer math locally so the timer-widget changes feel instant. If the
// cache doesn't have the task yet, we skip optimism and rely on the
// server response — the next refetch fills the gap.
function applyClientTimerAction(task: Task, action: TimerAction): Task {
  // Use the action's stamped `at` so optimistic math matches what the server will compute on replay.
  const now = action.at ? new Date(action.at) : new Date();
  // Coerce the persisted-cache string back into a Date, same trick the
  // timer-utils math uses. The cached row may carry an ISO string after
  // a localStorage rehydrate; treating it as a Date below would crash.
  const started =
    task.timerStartedAt instanceof Date
      ? task.timerStartedAt
      : task.timerStartedAt
        ? new Date(task.timerStartedAt)
        : null;
  const next: Task = { ...task, timerStartedAt: started };
  switch (action.kind) {
    case "start":
      if (!started) {
        next.timerStartedAt = now;
      }
      // Starting a timer wakes a snoozed task (task-level or all-subtasks-
      // snoozed), matching the server. Optimistically clear the snooze so the
      // row reappears in the active list immediately.
      if (isSnoozed(next)) {
        next.snooze = null;
        next.subtasks = next.subtasks.map((s) =>
          s.snooze ? { ...s, snooze: undefined } : s,
        );
      }
      break;
    case "pause":
      if (started) {
        const elapsed = (now.getTime() - started.getTime()) / 1000;
        next.timerAccumulatedSeconds = Math.max(
          0,
          task.timerAccumulatedSeconds + elapsed,
        );
        next.timerStartedAt = null;
      }
      break;
    case "add": {
      const current = started
        ? task.timerAccumulatedSeconds +
          (now.getTime() - started.getTime()) / 1000
        : task.timerAccumulatedSeconds;
      const after = Math.max(0, current + action.seconds);
      if (started) {
        next.timerAccumulatedSeconds = after;
        next.timerStartedAt = now;
      } else {
        next.timerAccumulatedSeconds = after;
        next.timerStartedAt = null;
      }
      break;
    }
    case "reset":
      next.timerAccumulatedSeconds = 0;
      next.timerStartedAt = null;
      break;
  }
  return next;
}

// Stable mutation-key for the timer. Defaults registered against this
// key survive cache rehydration; paused/offline mutations re-run with
// the registered mutationFn even though the component that originally
// fired them is long gone.
export const timerMutationKey = ["tasks", "timer"] as const;

type TimerVars = { id: string; action: TimerAction };
type TimerCtx = {
  prevOne?: { id: string; value: Task | undefined };
  prevTop?: Task[];
  prevList?: Task[];
  prevSelection?: SelectionResult;
  // Rolls back the optimistic auto-complete of the timer this action stops.
  completeSnap?: OptimisticSnapshot;
  // Per-task caches a start banked (the timer it switched away from).
  prevOnes?: PrevOne[];
};

// Call once after the QueryClient and ApiClient exist (web: at client
// construction; mobile: inside MobileApiProvider). Re-registering is a
// no-op overwrite — safe for HMR / re-mounts.
export function registerTimerMutationDefaults(qc: QueryClient, api: ApiClient) {
  qc.setMutationDefaults(timerMutationKey, {
    networkMode: "offlineFirst",
    mutationFn: (vars: TimerVars) => api.tasks.timer(vars.id, vars.action),
    onMutate: async (vars: TimerVars): Promise<TimerCtx> => {
      // Starting a timer selects that task server-side (the id acted on, not
      // the resolved keeper). Mirror it into the selection cache *before this
      // function's first await*: a caller may navigate Home the instant
      // mutate() returns, and only the synchronous prefix of onMutate has run
      // by then. Leaving the pointer stale until after an await lets the Focus
      // View mount, refetch, and race the not-yet-committed start.
      const prevSelection = qc.getQueryData<SelectionResult>(selectionKey);
      if (vars.action.kind === "pause") {
        // The Pause holds until the user acts (ADR-0009).
        setClockPausedInCache(qc, vars.action.at ?? new Date().toISOString());
      }
      if (vars.action.kind === "start") {
        setSelectedInCache(qc, vars.id);
        setClockPausedInCache(qc, null);
        // Drop a poll already in flight — it predates this start. revert:false
        // so cancelling can't restore the pointer we just overwrote.
        void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
      }

      await qc.cancelQueries({ queryKey: taskKeys.all });
      const issuer = findTaskInCaches(qc, vars.id);
      const targetId = issuer?.timekeeperId ?? vars.id;
      const target = issuer?.timekeeperId
        ? findTaskInCaches(qc, targetId)
        : issuer;
      // Mirror stopTimerTx: the timer this pause stops, or the one a start switches away from.
      const actedAt = vars.action.at ? new Date(vars.action.at) : new Date();
      const left = cachedSelectedTimer(qc, prevSelection);
      const stopped =
        vars.action.kind === "pause"
          ? target
          : vars.action.kind === "start" && left?.id !== targetId
            ? left
            : undefined;
      const completing =
        stopped && completesWhenStopped(stopped, actedAt) ? stopped : undefined;
      const completeSnap = completing
        ? await optimisticComplete(qc, completing.id)
        : undefined;
      // Pausing never unselects (CONTEXT.md); only a deletion (a one-off, or
      // the last occurrence of a Repeat-until series) drops the pointer.
      if (
        completing &&
        vars.action.kind === "pause" &&
        completionEndsTask(completing, actedAt)
      ) {
        setSelectedInCache(qc, null);
        void qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
      }
      const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
      const prevList = qc.getQueryData<Task[]>(taskKeys.list);
      const prevOne = target
        ? {
            id: targetId,
            value: qc.getQueryData<Task>(taskKeys.one(targetId)),
          }
        : undefined;
      // Selecting takes all of Between Time onto the task's timer (ADR-0009).
      let taken = 0;
      if (vars.action.kind === "start" && prevSelection?.between) {
        const at = vars.action.at ? new Date(vars.action.at) : new Date();
        taken = betweenSeconds(prevSelection.between, at);
        setBetweenInCache(qc, EMPTY_BETWEEN);
      }
      if (target && completing?.id !== targetId) {
        const acted = applyClientTimerAction(target, vars.action);
        const next = taken
          ? {
              ...acted,
              timerAccumulatedSeconds: acted.timerAccumulatedSeconds + taken,
            }
          : acted;
        qc.setQueryData<Task>(taskKeys.one(targetId), next);
        const patch = (xs: Task[] | undefined) =>
          xs?.map((t) => (t.id === targetId ? next : t));
        qc.setQueryData<Task[]>(taskKeys.top, patch);
        qc.setQueryData<Task[]>(taskKeys.list, patch);
      }
      // Mirror the server's one-timer rule: a start banks every other running
      // timer — in the per-task caches too. The left task's per-task cache has
      // no observer once it isn't Selected, so the settle refetch never
      // reaches it; left running there, its Jump Back In chip kept counting
      // wall-clock time (hours) on a paused task.
      const prevOnes =
        vars.action.kind === "start"
          ? patchTimersInCache(qc, (t) =>
              t.id !== targetId && t.timerStartedAt
                ? applyClientTimerAction(t, {
                    kind: "pause",
                    at: actedAt.toISOString(),
                  })
                : t,
            )
          : undefined;
      return {
        prevOne,
        prevTop,
        prevList,
        prevSelection,
        completeSnap,
        prevOnes,
      };
    },
    onSuccess: async (
      result: TimerResult,
      vars: TimerVars,
      ctx: TimerCtx | undefined,
    ) => {
      const { autoCompleted, ...server } = result;
      // A task the pause completed for good (a one-off, or a series that
      // ended) is gone server-side; don't write it back.
      const deleted =
        autoCompleted?.taskId === server.id &&
        (autoCompleted.deleted ?? server.repeat === "No Repeat");
      if (!deleted) {
        qc.setQueryData<Task>(taskKeys.one(server.id), server);
        const patch = (xs: Task[] | undefined) =>
          xs?.map((t) => (t.id === server.id ? server : t));
        qc.setQueryData<Task[]>(taskKeys.top, patch);
        qc.setQueryData<Task[]>(taskKeys.list, patch);
      }
      void qc.invalidateQueries({ queryKey: progressTodayKey });

      // The start has now actually committed the pointer server-side. Re-assert
      // it, cancelling any selection fetch still in flight — a GET issued
      // before the commit would otherwise land afterwards carrying the old
      // null pointer and knock the Focus View out from under the user.
      if (vars.action.kind === "start") {
        await qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
        setSelectedInCache(qc, vars.id);
      }

      // Global undo for the destructive timer verbs. Start/pause are excluded
      // by design — pressing the button again IS the undo, and un-pausing
      // retroactively would falsify elapsed time.
      if (vars.action.kind === "add") {
        const seconds = vars.action.seconds;
        const m = Math.round(Math.abs(seconds) / 60);
        undoRef.current.push({
          label: seconds >= 0 ? `Timer +${m}m` : `Timer −${m}m`,
          run: async () => {
            await api.tasks.timer(vars.id, { kind: "add", seconds: -seconds });
            invalidateTaskCaches(qc);
          },
        });
      } else if (vars.action.kind === "reset") {
        const prev = ctx?.prevOne?.value;
        const seconds = prev
          ? Math.round(currentTimerSeconds(prev, new Date()))
          : 0;
        if (seconds > 0) {
          undoRef.current.push({
            label: "Timer reset",
            run: async () => {
              await api.tasks.timer(vars.id, { kind: "add", seconds });
              invalidateTaskCaches(qc);
            },
          });
        }
      }

      pushAutoCompleteUndo(qc, api, autoCompleted);
      // Reconcile the optimistic auto-complete with what the server decided.
      if (autoCompleted || ctx?.completeSnap) invalidateTaskCaches(qc);
    },
    onError: (_e: unknown, _vars: TimerVars, ctx: TimerCtx | undefined) => {
      if (!ctx) return;
      // Newest first, so a cache written twice ends on its oldest value.
      for (const one of [...(ctx.prevOnes ?? [])].reverse()) {
        qc.setQueryData(taskKeys.one(one.id), one.value);
      }
      if (ctx.prevOne) {
        qc.setQueryData<Task | undefined>(
          taskKeys.one(ctx.prevOne.id),
          ctx.prevOne.value,
        );
      }
      qc.setQueryData<Task[] | undefined>(taskKeys.top, ctx.prevTop);
      qc.setQueryData<Task[] | undefined>(taskKeys.list, ctx.prevList);
      if (ctx.prevSelection !== undefined) {
        qc.setQueryData<SelectionResult>(selectionKey, ctx.prevSelection);
      }
      // Earliest snapshot last: it predates the target's own optimistic write.
      if (ctx.completeSnap) rollback(qc, ctx.completeSnap);
    },
  });
}

// Wraps mutate/mutateAsync so `at` is stamped on the variables BEFORE TanStack stores them in mutation.state.variables. Stamping inside onMutate would mutate that object in-place, which races with the PQCP serialiser if the process is killed in the gap between cache-add and onMutate.
export function useTaskTimer() {
  const mutation = useMutation<TimerResult, Error, TimerVars, TimerCtx>({
    mutationKey: [...timerMutationKey],
  });
  return {
    ...mutation,
    mutate: (vars: TimerVars) => mutation.mutate(stampAt(vars)),
    mutateAsync: (vars: TimerVars) => mutation.mutateAsync(stampAt(vars)),
  };
}

function stampAt(vars: TimerVars): TimerVars {
  if (vars.action.at) return vars;
  return {
    ...vars,
    action: { ...vars.action, at: new Date().toISOString() },
  };
}

// Debounced emoji suggestion from the TaskForm. Each call is a one-off
// Claude request — no cache, no optimistic state. Callers debounce on
// title-changes so we don't flood the API on every keystroke.
// The clock keeper (ADR-0009, "a clock runs while you use the app") --------
// One root-mounted hook per platform pokes it on any interaction (pointer,
// key, touch, foreground) and whenever the open editor changes; no screen
// calls "start timer" itself. `planClock` (shared with the server's
// keepClock) decides which clock; this predicts it in the caches so the UI
// never shows "no clock", then the server applies the same plan.

function cachedTask(qc: QueryClient, id: string): Task | undefined {
  return qc.getQueryData<Task>(taskKeys.one(id)) ?? findTaskInCaches(qc, id);
}

// Every timer row the caches show running (lists and per-task caches).
function cachedRunningTimerIds(qc: QueryClient): string[] {
  const ids = new Set<string>();
  const add = (t: Task | undefined) => {
    if (t?.timerStartedAt) ids.add(t.id);
  };
  qc.getQueryData<Task[]>(taskKeys.top)?.forEach(add);
  qc.getQueryData<Task[]>(taskKeys.list)?.forEach(add);
  for (const q of qc.getQueryCache().findAll({ queryKey: ["tasks", "get"] })) {
    add(q.state.data as Task | undefined);
  }
  return [...ids];
}

// The plan the caches imply, or null when the selection isn't loaded yet
// (nothing to decide against — the keeper waits for the first poll).
export function planClockFromCache(
  qc: QueryClient,
  editingTaskId: string | null,
): ClockPlan | null {
  const selection = qc.getQueryData<SelectionResult>(selectionKey);
  if (!selection) return null;
  return planClock({
    selectedTaskId: selection.selectedTaskId,
    lentTaskId: selection.lentTaskId ?? null,
    editingTaskId,
    betweenRunning: !!selection.between?.startedAt,
    paused: !!selection.clockPausedAt,
    runningTimerIds: cachedRunningTimerIds(qc),
    timerIdOf: (id) => cachedTask(qc, id)?.timekeeperId ?? id,
  });
}

// Apply a plan to the caches, ordered so no intermediate state shows every
// clock stopped. Mirrors keepClock on the server.
export function keepClockInCache(qc: QueryClient, plan: ClockPlan): ClockSnap {
  const prevSelection = qc.getQueryData<SelectionResult>(selectionKey);
  if (!prevSelection) return { prevOnes: [] };
  const prevTop = qc.getQueryData<Task[]>(taskKeys.top);
  const prevList = qc.getQueryData<Task[]>(taskKeys.list);
  const prevOnes: PrevOne[] = [];
  const iso = new Date().toISOString();
  const lentId = prevSelection.lentTaskId ?? null;
  const lentTimer = lentId
    ? (cachedTask(qc, lentId)?.timekeeperId ?? lentId)
    : null;
  const setLent = (id: string | null) =>
    qc.setQueryData<SelectionResult>(selectionKey, (p) =>
      p ? { ...p, lentTaskId: id } : p,
    );
  const pauseLent = () => {
    if (!lentTimer) return;
    prevOnes.push(
      ...patchTimersInCache(qc, (t) =>
        t.id === lentTimer && t.timerStartedAt
          ? applyClientTimerAction(t, { kind: "pause", at: iso })
          : t,
      ),
    );
  };
  const then = plan.then;
  if (then.kind === "lend") {
    const task = cachedTask(qc, then.taskId);
    const timer = task?.timekeeperId ? cachedTask(qc, task.timekeeperId) : task;
    if (timer) {
      // Start the edited task (taking all of Between Time) before stopping
      // anything else.
      const between = prevSelection.between ?? EMPTY_BETWEEN;
      const taken = betweenSeconds(between, new Date());
      prevOnes.push(
        ...patchTimersInCache(
          qc,
          (t) =>
            t.id === timer.id
              ? {
                  ...t,
                  timerStartedAt: t.timerStartedAt ?? new Date(iso),
                  timerAccumulatedSeconds: t.timerAccumulatedSeconds + taken,
                }
              : t,
          timer,
        ),
      );
      if (plan.returnLent && lentTimer !== timer.id) pauseLent();
      setLent(then.taskId);
      setBetweenInCache(qc, EMPTY_BETWEEN);
    }
  } else {
    if (plan.returnLent) setLent(null);
    if (then.kind === "none") {
      if (plan.returnLent) pauseLent();
    } else {
      // resume / between: the same prediction as after a task action.
      const snap = settleClockInCache(qc);
      prevOnes.push(...snap.prevOnes);
    }
  }
  return { prevSelection, prevTop, prevList, prevOnes };
}

export const keepClockMutationKey = ["selection", "keepClock"] as const;

// Returns `keep(editingTaskId)`: run the clock keeper now. Cheap to call on
// every interaction: it sends nothing when the caches already show the right
// clock running, or while a keep is in flight.
export function useKeepClock() {
  const qc = useQueryClient();
  const api = useApi();
  const mutation = useMutation<
    SelectionResult,
    Error,
    { editingTaskId: string | null },
    ClockSnap
  >({
    mutationKey: [...keepClockMutationKey],
    // One at a time, in order: leaving an editor while its loan is still in
    // flight must return the clock after the loan lands.
    scope: { id: "keepClock" },
    mutationFn: ({ editingTaskId }) => api.selection.keepClock(editingTaskId),
    onMutate: async ({ editingTaskId }) => {
      await qc.cancelQueries({ queryKey: selectionKey }, { revert: false });
      const plan = planClockFromCache(qc, editingTaskId);
      return plan ? keepClockInCache(qc, plan) : { prevOnes: [] };
    },
    onError: (_e, _v, snap) => rollbackClock(qc, snap),
    onSettled: () => invalidateTaskAndSelection(qc),
  });
  return (editingTaskId: string | null) => {
    const plan = planClockFromCache(qc, editingTaskId);
    if (!plan || planIsNoop(plan)) return;
    mutation.mutate({ editingTaskId });
  };
}

export function useSuggestEmojis() {
  const api = useApi();
  return useMutation({
    mutationFn: (title: string) => api.tasks.suggestEmojis(title),
  });
}

// Kick off a background fetch for a task's detail. Callers attach this
// to hover handlers so the data is in flight before the user navigates.
export function usePrefetchTask() {
  const qc = useQueryClient();
  const api = useApi();
  return (id: string) => {
    qc.prefetchQuery({
      queryKey: taskKeys.one(id),
      queryFn: () => api.tasks.get(id),
    });
  };
}

// Copy a list-cached task into taskKeys.one(id) so the detail page
// renders without waiting for a fetch. Idempotent — won't clobber a
// fresher server response if a prefetch already landed.
export function usePrimeTaskCache() {
  const qc = useQueryClient();
  return (task: Task) => {
    qc.setQueryData<Task>(taskKeys.one(task.id), (prev) => prev ?? task);
  };
}

// Between Time's controls (ADR-0009): pause/resume, ± adjust, Clear. Mirrors
// the task timer's mutation — optimistic on the selection cache, server state
// written back on success — and pushes an undo for the destructive verbs.
export function useBetweenTimer() {
  const api = useApi();
  const qc = useQueryClient();
  const undo = useUndo();
  return useMutation<
    BetweenState,
    Error,
    BetweenAction,
    { prev?: SelectionResult; seconds: number }
  >({
    mutationFn: (action) => api.selection.between(action),
    onMutate: async (action) => {
      await qc.cancelQueries({ queryKey: selectionKey });
      const prev = qc.getQueryData<SelectionResult>(selectionKey);
      const now = action.at ? new Date(action.at) : new Date();
      const current = prev?.between ?? EMPTY_BETWEEN;
      const next = applyBetweenAction(current, action, now);
      setBetweenInCache(qc, next);
      if (action.kind === "pause") setClockPausedInCache(qc, now.toISOString());
      if (action.kind === "start" && next.startedAt) {
        setClockPausedInCache(qc, null);
      }
      return { prev, seconds: Math.round(betweenSeconds(current, now)) };
    },
    onError: (_e, _a, ctx) => {
      if (ctx?.prev) qc.setQueryData(selectionKey, ctx.prev);
    },
    onSuccess: (server, action, ctx) => {
      setBetweenInCache(qc, server);
      if (action.kind === "add") {
        const seconds = action.seconds;
        const m = Math.round(Math.abs(seconds) / 60);
        undo.push({
          label: seconds >= 0 ? `Between +${m}m` : `Between −${m}m`,
          run: async () => {
            await api.selection.between({ kind: "add", seconds: -seconds });
            void qc.invalidateQueries({ queryKey: selectionKey });
          },
        });
      } else if (action.kind === "reset" && ctx && ctx.seconds > 0) {
        const seconds = ctx.seconds;
        undo.push({
          label: "Between Time cleared",
          run: async () => {
            await api.selection.between({ kind: "add", seconds });
            void qc.invalidateQueries({ queryKey: selectionKey });
          },
        });
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: selectionKey });
    },
  });
}
