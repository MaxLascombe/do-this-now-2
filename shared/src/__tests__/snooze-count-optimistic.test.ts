import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { optimisticSnoozeTask, selectionKey, taskKeys } from "../queries";
import type { SubTask, Task } from "../types";
import { makeTask } from "./_factories";

// A subtask (step) snooze defers one step, not the task: the task's
// snoozeCount must not move in ANY cache, at ANY moment of the optimistic
// update — not even for the instant before the server echo lands.

const sub = (title: string, over: Partial<SubTask> = {}): SubTask => ({
  title,
  done: false,
  ...over,
});

type CacheState = {
  name: string;
  top: boolean;
  list: boolean;
  one: boolean;
  selected: boolean;
};

const cacheStates: CacheState[] = [
  {
    name: "top + list + one, selected",
    top: true,
    list: true,
    one: true,
    selected: true,
  },
  {
    name: "top + list, selected",
    top: true,
    list: true,
    one: false,
    selected: true,
  },
  {
    name: "top only, selected",
    top: true,
    list: false,
    one: false,
    selected: true,
  },
  {
    name: "list only, selected",
    top: false,
    list: true,
    one: false,
    selected: true,
  },
  {
    name: "one only (selected, not ranked)",
    top: false,
    list: false,
    one: true,
    selected: true,
  },
  {
    name: "top + list + one, nothing selected",
    top: true,
    list: true,
    one: true,
    selected: false,
  },
];

function seed(task: Task, others: Task[], s: CacheState) {
  const qc = new QueryClient();
  if (s.top) qc.setQueryData(taskKeys.top, [task, ...others]);
  if (s.list) qc.setQueryData(taskKeys.list, [task, ...others]);
  if (s.one) qc.setQueryData(taskKeys.one(task.id), task);
  qc.setQueryData(selectionKey, {
    selectedTaskId: s.selected ? task.id : null,
  });
  return qc;
}

// Every copy of task `id` currently in the caches.
function copiesOf(qc: QueryClient, id: string): Task[] {
  const out: Task[] = [];
  for (const q of qc.getQueryCache().findAll({ queryKey: ["tasks"] })) {
    const d = q.state.data;
    if (Array.isArray(d)) out.push(...(d as Task[]).filter((t) => t.id === id));
    else if (d && (d as Task).id === id) out.push(d as Task);
  }
  return out;
}

// Record the snoozeCount of every copy of `id` after every cache write.
function watchCounts(qc: QueryClient, id: string) {
  const seen = new Set<number>();
  const record = () => {
    for (const t of copiesOf(qc, id)) seen.add(t.snoozeCount ?? 0);
  };
  record();
  const unsub = qc.getQueryCache().subscribe(record);
  return { seen, stop: unsub };
}

const b = makeTask({ id: "b", title: "B" });

const subtaskTasks: { name: string; task: Task }[] = [
  {
    name: "first of several steps",
    task: makeTask({
      id: "a",
      snoozeCount: 3,
      subtasks: [sub("one"), sub("two"), sub("three")],
    }),
  },
  {
    name: "last actionable step (task leaves the list)",
    task: makeTask({
      id: "a",
      snoozeCount: 3,
      subtasks: [
        sub("one", { done: true }),
        sub("two", { snooze: "2999-01-01T00:00:00.000Z" }),
        sub("three"),
      ],
    }),
  },
  {
    name: "every step already snoozed (re-snoozes a step)",
    task: makeTask({
      id: "a",
      snoozeCount: 3,
      subtasks: [
        sub("one", { snooze: "2999-01-01T00:00:00.000Z" }),
        sub("two", { snooze: "2999-01-01T00:00:00.000Z" }),
      ],
    }),
  },
];

describe("subtask snooze leaves snoozeCount alone (optimistic)", () => {
  for (const { name: taskName, task } of subtaskTasks) {
    for (const running of [false, true]) {
      const t: Task = running
        ? { ...task, timeframeType: "fluid", timerStartedAt: new Date() }
        : task;
      for (const s of cacheStates) {
        for (const flow of [false, true]) {
          it(`${taskName} — ${s.name}, ${running ? "running" : "paused"}${
            flow ? ", auto-flow" : ""
          }`, async () => {
            const qc = seed(t, [b], s);
            const w = watchCounts(qc, "a");

            await optimisticSnoozeTask(qc, {
              id: "a",
              allSubtasks: false,
              flow,
            });
            w.stop();

            expect([...w.seen]).toEqual([3]);
            for (const c of copiesOf(qc, "a")) expect(c.snoozeCount).toBe(3);
          });
        }
      }
    }
  }
});

describe("whole-task snooze counts exactly once (optimistic)", () => {
  const plain = makeTask({ id: "a", snoozeCount: 3 });
  const withSteps = makeTask({
    id: "a",
    snoozeCount: 3,
    subtasks: [sub("one"), sub("two")],
  });
  for (const [name, task, allSubtasks] of [
    ["no subtasks", plain, false],
    ["allSubtasks on a task with steps", withSteps, true],
  ] as const) {
    for (const s of cacheStates) {
      it(`${name} — ${s.name}`, async () => {
        const qc = seed(task, [b], s);
        const w = watchCounts(qc, "a");

        await optimisticSnoozeTask(qc, { id: "a", allSubtasks });
        w.stop();

        // Never more than +1 in any cache at any moment.
        for (const n of w.seen) expect(n === 3 || n === 4).toBe(true);
        for (const c of copiesOf(qc, "a")) {
          expect([3, 4]).toContain(c.snoozeCount);
        }
      });
    }
  }

  it("does not double-count once the server echo lands", async () => {
    const qc = seed(plain, [b], cacheStates[0]);
    await optimisticSnoozeTask(qc, { id: "a", allSubtasks: false });
    // The echo: the server's row (counted once) replaces every copy.
    const echoed = {
      ...plain,
      snoozeCount: 4,
      snooze: "2999-01-01T00:00:00.000Z",
    };
    qc.setQueryData(taskKeys.one("a"), echoed);
    qc.setQueryData<Task[]>(taskKeys.list, (xs) =>
      xs ? [...xs.filter((x) => x.id !== "a"), echoed] : xs,
    );
    for (const c of copiesOf(qc, "a")) expect(c.snoozeCount).toBe(4);
  });
});

// Home's list cache (`taskKeys.list`) is only observed on the Tasks page (or
// when the Top Tasks are empty), so it can hold an old copy of a task — e.g.
// fetched while a whole-task snooze was in place, before Undo took the count
// back down. A Focus View step snooze must not copy that stale count over the
// fresh Top Tasks copy Home is showing.
describe("subtask snooze with a stale list copy", () => {
  const steps = [sub("one"), sub("two")];
  const fresh = makeTask({ id: "a", snoozeCount: 3, subtasks: steps });
  const stale = makeTask({
    id: "a",
    snoozeCount: 4,
    snooze: "2999-01-01T00:00:00.000Z",
    subtasks: steps,
  });

  function seedStale(flowRunning: boolean) {
    const qc = new QueryClient();
    // The list was fetched first, then the top list refreshed after the Undo.
    qc.setQueryData(taskKeys.list, [stale, b], { updatedAt: 1_000 });
    const top = flowRunning
      ? {
          ...fresh,
          timeframeType: "fluid" as const,
          timerStartedAt: new Date(),
        }
      : fresh;
    qc.setQueryData(taskKeys.top, [top, b], { updatedAt: 2_000 });
    qc.setQueryData(taskKeys.one("a"), top, { updatedAt: 2_000 });
    qc.setQueryData(selectionKey, { selectedTaskId: "a" });
    return qc;
  }

  for (const flow of [false, true]) {
    it(`keeps the shown count (Focus View step snooze${flow ? ", auto-flow" : ""})`, async () => {
      const qc = seedStale(flow);
      const shown = () =>
        qc.getQueryData<Task[]>(taskKeys.top)?.find((t) => t.id === "a");
      const seen = new Set<number>();
      const unsub = qc.getQueryCache().subscribe(() => {
        const t = shown();
        if (t) seen.add(t.snoozeCount ?? 0);
      });

      await optimisticSnoozeTask(qc, { id: "a", allSubtasks: false, flow });
      unsub();

      expect([...seen].every((n) => n === 3)).toBe(true);
      expect(shown()?.snoozeCount).toBe(3);
      // The step itself was snoozed on the copy Home shows.
      expect(shown()?.subtasks[0].snooze).toBeTruthy();
      // And the list keeps its own count rather than gaining one.
      const listed = qc
        .getQueryData<Task[]>(taskKeys.list)
        ?.find((t) => t.id === "a");
      expect(listed?.snoozeCount).toBe(4);
    });
  }
});
