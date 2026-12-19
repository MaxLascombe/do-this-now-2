import { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerTimerMutationDefaults,
  selectionKey,
  taskKeys,
  timerMutationKey,
} from "../queries";
import { completesWhenStopped } from "../timer-utils";
import { createUndoStack, undoRef } from "../undo";
import { makeTask } from "./_factories";
import type { ApiClient } from "../api-client";

// The server decides auto-completion (stopTimerTx); the client only mirrors it.
// These guard that no exit path calls complete itself any more.

const NOW = new Date("2026-05-15T12:00:00Z");

type TimerDefaults = {
  onMutate: (vars: unknown) => Promise<unknown>;
  onSuccess: (data: unknown, vars: unknown, ctx: unknown) => Promise<unknown>;
  onError: (err: unknown, vars: unknown, ctx: unknown) => void;
};

function setup() {
  const api = {
    tasks: { complete: vi.fn(), timer: vi.fn() },
    history: { undo: vi.fn() },
  } as unknown as ApiClient;
  const qc = new QueryClient();
  registerTimerMutationDefaults(qc, api);
  const d = qc.getMutationDefaults([
    ...timerMutationKey,
  ]) as unknown as TimerDefaults;
  return { api, qc, d };
}

// Running for 31 minutes against a 30-minute target.
const pastGoal = (over: Parameters<typeof makeTask>[0] = {}) =>
  makeTask({
    timeframeType: "fixed",
    timeFrame: 30,
    timerStartedAt: new Date(Date.now() - 31 * 60_000),
    ...over,
  });

const ids = (qc: QueryClient) =>
  qc.getQueryData<{ id: string }[]>(taskKeys.top)?.map((t) => t.id);

beforeEach(() => {
  undoRef.current = createUndoStack();
});

describe("completesWhenStopped", () => {
  const fixed = (over: Parameters<typeof makeTask>[0]) =>
    makeTask({ timeframeType: "fixed", timeFrame: 30, ...over });

  it("is true for a running fixed timer at or past its target", () => {
    const startedAt = new Date(NOW.getTime() - 30 * 60_000);
    expect(
      completesWhenStopped(fixed({ timerStartedAt: startedAt }), NOW),
    ).toBe(true);
  });

  it("is false once the timer is already paused, even past the target", () => {
    expect(
      completesWhenStopped(fixed({ timerAccumulatedSeconds: 3600 }), NOW),
    ).toBe(false);
  });

  it("is false below the target", () => {
    const startedAt = new Date(NOW.getTime() - 29 * 60_000);
    expect(
      completesWhenStopped(fixed({ timerStartedAt: startedAt }), NOW),
    ).toBe(false);
  });
});

describe("timer start from Jump Back In", () => {
  it("mirrors the completion of the task left, without calling complete", async () => {
    const { api, qc, d } = setup();
    const left = pastGoal({ id: "left", title: "Left" });
    const next = makeTask({ id: "next", timeframeType: "fluid" });
    qc.setQueryData(taskKeys.top, [left, next]);
    qc.setQueryData(taskKeys.list, [left, next]);
    qc.setQueryData(selectionKey, { selectedTaskId: "left" });
    const vars = { id: "next", action: { kind: "start" } };

    const ctx = await d.onMutate(vars);
    expect(ids(qc)).toEqual(["next"]);

    await d.onSuccess(
      {
        ...next,
        timerStartedAt: new Date(),
        autoCompleted: { taskId: "left", historyId: "h1", title: "Left" },
      },
      vars,
      ctx,
    );
    expect(api.tasks.complete).not.toHaveBeenCalled();
    expect(undoRef.current.peek()?.label).toBe("Done 'Left'");
  });

  it("leaves a sibling Child of the same running Keeper alone", async () => {
    const { qc, d } = setup();
    const keeper = pastGoal({ id: "keeper" });
    const a = makeTask({ id: "a", timekeeperId: "keeper" });
    const b = makeTask({ id: "b", timekeeperId: "keeper" });
    qc.setQueryData(taskKeys.top, [keeper, a, b]);
    qc.setQueryData(selectionKey, { selectedTaskId: "a" });

    await d.onMutate({ id: "b", action: { kind: "start" } });

    expect(ids(qc)).toEqual(["keeper", "a", "b"]);
  });

  it("rolls the optimistic completion back if the start fails", async () => {
    const { qc, d } = setup();
    const left = pastGoal({ id: "left" });
    const next = makeTask({ id: "next", timeframeType: "fluid" });
    qc.setQueryData(taskKeys.top, [left, next]);
    qc.setQueryData(selectionKey, { selectedTaskId: "left" });
    const vars = { id: "next", action: { kind: "start" } };

    const ctx = await d.onMutate(vars);
    d.onError(new Error("offline"), vars, ctx);

    expect(ids(qc)).toEqual(["left", "next"]);
  });
});

describe("timer pause past the target", () => {
  it("mirrors the completion and drops a one-off from the Focus View, without calling complete", async () => {
    const { api, qc, d } = setup();
    const task = pastGoal({ id: "one-off" });
    qc.setQueryData(taskKeys.top, [task]);
    qc.setQueryData(selectionKey, { selectedTaskId: "one-off" });
    const vars = { id: "one-off", action: { kind: "pause" } };

    const ctx = await d.onMutate(vars);
    await d.onSuccess(
      {
        ...task,
        timerStartedAt: null,
        autoCompleted: { taskId: "one-off", historyId: "h1", title: "A task" },
      },
      vars,
      ctx,
    );

    expect(ids(qc)).toEqual([]);
    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: null,
    });
    expect(api.tasks.complete).not.toHaveBeenCalled();
  });

  it("keeps a repeating task selected", async () => {
    const { qc, d } = setup();
    const task = pastGoal({ id: "habit", repeat: "Daily" });
    qc.setQueryData(taskKeys.top, [task]);
    qc.setQueryData(selectionKey, { selectedTaskId: "habit" });

    await d.onMutate({ id: "habit", action: { kind: "pause" } });

    expect(qc.getQueryData(selectionKey)).toMatchObject({
      selectedTaskId: "habit",
    });
  });
});
