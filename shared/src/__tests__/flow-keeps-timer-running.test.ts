import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import {
  optimisticCompleteTask,
  optimisticSnoozeTask,
  rollbackCompleteTask,
  selectionKey,
  taskKeys,
} from "../queries";
import type { SelectionResult } from "../api-client";
import type { Task } from "../types";
import { makeTask } from "./_factories";

// A Done (or running Snooze) that flows from the Focus View hands the clock
// straight to the next Top Task (ADR-0005). The timer the Focus View shows —
// the Selected Task's, or its Keeper's for a Child — must read as running in
// every cache state on the way, not only once the server's echo lands.

const started = new Date(Date.now() - 10 * 60_000);

function seed(tasks: Task[], selectedTaskId: string) {
  const qc = new QueryClient();
  // The Keeper's due date sits beyond the horizon: it isn't a Top Task.
  qc.setQueryData(
    taskKeys.top,
    tasks.filter((t) => t.id !== "k"),
  );
  qc.setQueryData(taskKeys.list, tasks);
  // The Focus View reads a Child's Keeper (and the fetched Selected Task)
  // from the per-task cache.
  for (const t of tasks) qc.setQueryData(taskKeys.one(t.id), t);
  qc.setQueryData<SelectionResult>(selectionKey, {
    selectedTaskId,
  } as SelectionResult);
  return qc;
}

// What HeroTimer would render right now: the Selected Task's resolved timer.
function shownTimer(qc: QueryClient): Task | undefined {
  const id = qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId;
  if (!id) return undefined;
  const get = (x: string) =>
    qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => t.id === x) ??
    qc.getQueryData<Task>(taskKeys.one(x));
  const selected = get(id);
  if (!selected) return undefined;
  return selected.timekeeperId
    ? qc.getQueryData<Task>(taskKeys.one(selected.timekeeperId))
    : selected;
}

// Record the shown timer after every cache write.
function watchShownTimer(qc: QueryClient) {
  const seen: Array<{ id: string | undefined; running: boolean }> = [];
  const unsub = qc.getQueryCache().subscribe((e) => {
    if (e.type !== "updated") return;
    const t = shownTimer(qc);
    seen.push({ id: t?.id, running: !!t?.timerStartedAt });
  });
  return { seen, unsub };
}

describe("flowing Done keeps the clock running", () => {
  // "Read" keeps the time for two Children; finishing one flows to the next.
  const keeper = makeTask({
    id: "k",
    title: "Read",
    timeFrame: 30,
    timeframeType: "fluid",
    due: "2999-1-1",
    timerStartedAt: started,
    timerAccumulatedSeconds: 120,
  });
  const childA = makeTask({ id: "a", title: "Ch. 1", timekeeperId: "k" });
  const childB = makeTask({ id: "b", title: "Ch. 2", timekeeperId: "k" });
  const other = makeTask({ id: "o", title: "Other", timeframeType: "fluid" });

  it("Child → sibling Child: the shared Keeper never reads as paused", async () => {
    const qc = seed([childA, childB, other, keeper], "a");
    const { seen, unsub } = watchShownTimer(qc);

    await optimisticCompleteTask(qc, { id: "a", flow: true });
    unsub();

    const selected =
      qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId;
    expect(selected).toBe("b");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((s) => !s.running)).toEqual([]);
    // Flowing through, not restarting: the Keeper's clock is untouched.
    const k = qc.getQueryData<Task>(taskKeys.one("k"));
    expect(k?.timerStartedAt).toEqual(started);
    expect(k?.timerAccumulatedSeconds).toBe(120);
  });

  it("task → different task: the next task runs at once, the old Keeper banks", async () => {
    const qc = seed([childA, other, keeper], "a");
    const { seen, unsub } = watchShownTimer(qc);

    await optimisticCompleteTask(qc, { id: "a", flow: true });
    unsub();

    expect(qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId).toBe(
      "o",
    );
    expect(seen.filter((s) => !s.running)).toEqual([]);
    expect(
      qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => t.id === "o")
        ?.timerStartedAt,
    ).toBeTruthy();
    expect(
      qc.getQueryData<Task>(taskKeys.one("o"))?.timerStartedAt,
    ).toBeTruthy();
    // One timer at a time: the Keeper left behind is paused with its time banked.
    const k = qc.getQueryData<Task>(taskKeys.one("k"));
    expect(k?.timerStartedAt).toBeNull();
    expect(k?.timerAccumulatedSeconds).toBeGreaterThanOrEqual(
      120 + 10 * 60 - 1,
    );
  });

  it("a row (non-flowing) Done doesn't flow: the Selected Task's clock runs", async () => {
    const qc = seed([childA, other, keeper], "o");

    await optimisticCompleteTask(qc, { id: "a" });

    // No flow: the selection stays put. Any task action restarts the paused
    // Selected Task's timer (ADR-0009) and banks every other one.
    expect(qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId).toBe(
      "o",
    );
    expect(
      qc.getQueryData<Task>(taskKeys.one("o"))?.timerStartedAt,
    ).not.toBeNull();
    expect(qc.getQueryData<Task>(taskKeys.one("k"))?.timerStartedAt).toBeNull();
  });

  it("a failed request puts every timer back", async () => {
    const qc = seed([childA, other, keeper], "a");

    const ctx = await optimisticCompleteTask(qc, { id: "a", flow: true });
    rollbackCompleteTask(qc, ctx);

    expect(qc.getQueryData<Task>(taskKeys.one("k"))?.timerStartedAt).toEqual(
      started,
    );
    expect(qc.getQueryData<Task>(taskKeys.one("o"))?.timerStartedAt).toBeNull();
    expect(qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId).toBe(
      "a",
    );
  });

  it("a subtask advance keeps the running timer and the selection", async () => {
    const task = makeTask({
      id: "t",
      timeframeType: "fluid",
      timerStartedAt: started,
      subtasks: [
        { title: "one", done: false },
        { title: "two", done: false },
      ],
    });
    const qc = seed([task, other], "t");
    const { seen, unsub } = watchShownTimer(qc);

    await optimisticCompleteTask(qc, { id: "t", flow: false });
    unsub();

    expect(seen.filter((s) => !s.running)).toEqual([]);
    expect(qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId).toBe(
      "t",
    );
  });
});

describe("flowing Snooze keeps the clock running", () => {
  it("starts the flowed-to task at once", async () => {
    const running = makeTask({
      id: "r",
      timeframeType: "fluid",
      timerStartedAt: started,
    });
    const next = makeTask({ id: "n", timeframeType: "fluid" });
    const qc = seed([running, next], "r");
    const { seen, unsub } = watchShownTimer(qc);

    await optimisticSnoozeTask(qc, { id: "r", allSubtasks: true, flow: true });
    unsub();

    expect(qc.getQueryData<SelectionResult>(selectionKey)?.selectedTaskId).toBe(
      "n",
    );
    expect(seen.filter((s) => !s.running)).toEqual([]);
  });
});
