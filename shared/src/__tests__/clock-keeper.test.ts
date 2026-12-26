import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { editingTaskIdFromPath, planClock, planIsNoop } from "../clock";
import {
  keepClockInCache,
  planClockFromCache,
  rollbackClock,
  selectionKey,
  settleClockInCache,
  taskKeys,
} from "../queries";
import type { ClockState } from "../clock";
import type { SelectionResult } from "../api-client";
import type { BetweenState } from "../between";
import type { Task } from "../types";
import { makeTask } from "./_factories";

// The clock keeper (ADR-0009, "a clock runs while you use the app"): the
// shared decision (planClock) and its optimistic prediction in the caches.
// The server half is web/src/server/lib/__tests__/clock-keeper.test.ts.

const base: ClockState = {
  selectedTaskId: null,
  lentTaskId: null,
  editingTaskId: null,
  betweenRunning: false,
  paused: false,
  runningTimerIds: [],
  timerIdOf: (id) => id,
};
const plan = (over: Partial<ClockState>) => planClock({ ...base, ...over });

describe("planClock", () => {
  it("idle → Between Time", () => {
    expect(plan({})).toEqual({ returnLent: false, then: { kind: "between" } });
  });

  it("Between Time running → nothing", () => {
    expect(planIsNoop(plan({ betweenRunning: true }))).toBe(true);
  });

  it("a paused Selected Task → it resumes", () => {
    expect(plan({ selectedTaskId: "s" }).then).toEqual({
      kind: "resume",
      taskId: "s",
    });
  });

  it("a task timer running → nothing, even in another task’s editor", () => {
    expect(planIsNoop(plan({ runningTimerIds: ["s"] }))).toBe(true);
    expect(
      planIsNoop(plan({ runningTimerIds: ["s"], editingTaskId: "e" })),
    ).toBe(true);
  });

  it("in an editor, nothing running → lend it the clock", () => {
    expect(plan({ editingTaskId: "e", betweenRunning: true }).then).toEqual({
      kind: "lend",
      taskId: "e",
    });
  });

  it("in an editor with a paused Selected Task → the edited task borrows", () => {
    expect(plan({ editingTaskId: "e", selectedTaskId: "s" }).then).toEqual({
      kind: "lend",
      taskId: "e",
    });
  });

  it("editing the Selected Task → it just resumes, no loan", () => {
    expect(plan({ editingTaskId: "s", selectedTaskId: "s" }).then).toEqual({
      kind: "resume",
      taskId: "s",
    });
  });

  it("still in the lent editor, lent timer running → nothing", () => {
    expect(
      planIsNoop(
        plan({ lentTaskId: "e", editingTaskId: "e", runningTimerIds: ["e"] }),
      ),
    ).toBe(true);
  });

  it("left the editor → give the clock back, then Between Time", () => {
    expect(plan({ lentTaskId: "e", runningTimerIds: ["e"] })).toEqual({
      returnLent: true,
      then: { kind: "between" },
    });
  });

  it("left the editor with a paused Selected Task → back to it", () => {
    expect(
      plan({ lentTaskId: "e", runningTimerIds: ["e"], selectedTaskId: "s" }),
    ).toEqual({ returnLent: true, then: { kind: "resume", taskId: "s" } });
  });

  it("a Child’s loan runs on its Keeper: returning it frees the Keeper", () => {
    expect(
      plan({
        lentTaskId: "child",
        runningTimerIds: ["keeper"],
        timerIdOf: (id) => (id === "child" ? "keeper" : id),
      }),
    ).toEqual({ returnLent: true, then: { kind: "between" } });
  });

  it("moving from one editor to another → the loan moves", () => {
    expect(
      plan({ lentTaskId: "a", editingTaskId: "b", runningTimerIds: ["a"] }),
    ).toEqual({ returnLent: true, then: { kind: "lend", taskId: "b" } });
  });
});

describe("planClock — a Pause holds until you act", () => {
  it("paused, nothing Selected → nothing (no Between Time)", () => {
    expect(planIsNoop(plan({ paused: true }))).toBe(true);
  });

  it("paused Selected Task → nothing, it stays paused", () => {
    expect(planIsNoop(plan({ paused: true, selectedTaskId: "s" }))).toBe(true);
  });

  it("paused, opening an editor → no loan", () => {
    expect(planIsNoop(plan({ paused: true, editingTaskId: "e" }))).toBe(true);
    expect(
      planIsNoop(
        plan({ paused: true, editingTaskId: "s", selectedTaskId: "s" }),
      ),
    ).toBe(true);
  });

  it("paused after leaving a lent editor → the loan goes back, nothing starts", () => {
    expect(
      plan({ paused: true, lentTaskId: "e", selectedTaskId: "s" }),
    ).toEqual({ returnLent: true, then: { kind: "none" } });
  });
});

describe("editingTaskIdFromPath", () => {
  it("reads the editor route on both platforms", () => {
    expect(editingTaskIdFromPath("/tasks/abc-1/edit")).toBe("abc-1");
    expect(editingTaskIdFromPath("/tasks/abc-1/edit/")).toBe("abc-1");
    expect(editingTaskIdFromPath("/tasks/abc-1")).toBeNull();
    expect(editingTaskIdFromPath("/tasks")).toBeNull();
    expect(editingTaskIdFromPath("/")).toBeNull();
  });
});

// --- the optimistic prediction ------------------------------------------

const IDLE: BetweenState = { startedAt: null, accumulatedSeconds: 0 };
const startedAgo = (min: number) => new Date(Date.now() - min * 60_000);

function seed(tasks: Task[], selection: Partial<SelectionResult> = {}) {
  const qc = new QueryClient();
  qc.setQueryData(taskKeys.top, tasks);
  qc.setQueryData(taskKeys.list, tasks);
  for (const t of tasks) qc.setQueryData(taskKeys.one(t.id), t);
  qc.setQueryData<SelectionResult>(selectionKey, {
    selectedTaskId: null,
    between: IDLE,
    ...selection,
  });
  return qc;
}
const sel = (qc: QueryClient) =>
  qc.getQueryData<SelectionResult>(selectionKey)!;
const one = (qc: QueryClient, id: string) =>
  qc.getQueryData<Task>(taskKeys.one(id))!;
const anyRunning = (qc: QueryClient) =>
  !!sel(qc).between?.startedAt ||
  qc
    .getQueryCache()
    .findAll({ queryKey: ["tasks"] })
    .some((q) => {
      const d = q.state.data as Task | Task[] | undefined;
      return Array.isArray(d)
        ? d.some((t) => t.timerStartedAt)
        : !!d?.timerStartedAt;
    });

function keep(qc: QueryClient, editing: string | null) {
  const gaps: string[] = [];
  const unsub = qc.getQueryCache().subscribe((e) => {
    if (e.type === "updated" && !anyRunning(qc))
      gaps.push(String(e.query.queryKey));
  });
  const p = planClockFromCache(qc, editing)!;
  const snap = keepClockInCache(qc, p);
  unsub();
  return { snap, gaps };
}

const a = makeTask({ id: "a", title: "A" });
const s = makeTask({ id: "s", title: "S" });

describe("keepClockInCache", () => {
  it("no selection cache yet → no plan (waits for the first poll)", () => {
    expect(planClockFromCache(new QueryClient(), null)).toBeNull();
  });

  it("idle → Between Time starts", () => {
    const qc = seed([a]);
    keep(qc, null);
    expect(sel(qc).between?.startedAt).not.toBeNull();
  });

  it("opening an editor with Between Time running → the task runs with all of it, not Selected", () => {
    const qc = seed([a], {
      between: { startedAt: startedAgo(1), accumulatedSeconds: 240 },
    });
    const { gaps } = keep(qc, "a");
    expect(gaps).toEqual([]);
    expect(sel(qc).lentTaskId).toBe("a");
    expect(sel(qc).selectedTaskId).toBeNull();
    expect(sel(qc).between).toEqual(IDLE);
    expect(one(qc, "a").timerStartedAt).not.toBeNull();
    expect(one(qc, "a").timerAccumulatedSeconds).toBeGreaterThanOrEqual(299);
  });

  it("leaving the editor → the task pauses, Between Time starts, no gap", () => {
    const qc = seed([{ ...a, timerStartedAt: startedAgo(2) }], {
      lentTaskId: "a",
    });
    const { gaps } = keep(qc, null);
    expect(gaps).toEqual([]);
    expect(sel(qc).lentTaskId).toBeNull();
    expect(one(qc, "a").timerStartedAt).toBeNull();
    expect(one(qc, "a").timerAccumulatedSeconds).toBeGreaterThanOrEqual(119);
    expect(sel(qc).between?.startedAt).not.toBeNull();
  });

  it("leaving the editor with a paused Selected Task → it resumes, no gap", () => {
    const qc = seed([{ ...a, timerStartedAt: startedAgo(2) }, s], {
      lentTaskId: "a",
      selectedTaskId: "s",
    });
    const { gaps } = keep(qc, null);
    expect(gaps).toEqual([]);
    expect(one(qc, "s").timerStartedAt).not.toBeNull();
    expect(one(qc, "a").timerStartedAt).toBeNull();
    expect(sel(qc).between?.startedAt ?? null).toBeNull();
  });

  it("a task running → no plan to apply", () => {
    const qc = seed([{ ...s, timerStartedAt: startedAgo(1) }, a], {
      selectedTaskId: "s",
    });
    expect(planIsNoop(planClockFromCache(qc, "a")!)).toBe(true);
  });

  it("a Pause in the cache → no plan to apply", () => {
    const qc = seed([s], {
      selectedTaskId: "s",
      clockPausedAt: new Date().toISOString(),
    });
    expect(planIsNoop(planClockFromCache(qc, null)!)).toBe(true);
    expect(planIsNoop(planClockFromCache(qc, "a")!)).toBe(true);
  });

  it("a task action ends the Pause in the cache", () => {
    const qc = seed([s], {
      selectedTaskId: "s",
      clockPausedAt: new Date().toISOString(),
    });
    const snap = settleClockInCache(qc);
    expect(sel(qc).clockPausedAt).toBeNull();
    expect(one(qc, "s").timerStartedAt).not.toBeNull();
    rollbackClock(qc, snap);
    expect(sel(qc).clockPausedAt).not.toBeNull();
  });

  it("rolls back exactly", () => {
    const qc = seed([a], {
      between: { startedAt: startedAgo(1), accumulatedSeconds: 10 },
    });
    const before = { sel: sel(qc), a: one(qc, "a") };
    const { snap } = keep(qc, "a");
    rollbackClock(qc, snap);
    expect(sel(qc)).toEqual(before.sel);
    expect(one(qc, "a")).toEqual(before.a);
  });
});
