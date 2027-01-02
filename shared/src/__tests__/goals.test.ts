import { describe, expect, it } from "vitest";

import { goalPageRows, pickableGoals } from "../goals";
import { mergeTaskEdits, sameTaskInput, taskToInput } from "../task-input";
import { makeTask } from "./_factories";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("task input with a goal", () => {
  const base = { ...taskToInput(makeTask({ timeFrame: 10 })), goalId: null };

  it("leaves the goal out for a task cached before goals existed", () => {
    const sent = JSON.parse(JSON.stringify(taskToInput(makeTask())));
    expect(sent).not.toHaveProperty("goalId");
  });

  it("keeps a goal Claude set while the user edited something else", () => {
    expect(
      mergeTaskEdits(base, { ...base, title: "New" }, { ...base, goalId: A }),
    ).toMatchObject({ title: "New", goalId: A });
    expect(
      mergeTaskEdits(base, { ...base, goalId: B }, { ...base, goalId: A }),
    ).toMatchObject({ goalId: B });
  });

  it("treats a new goal as a change the edit form must show", () => {
    const t = makeTask();
    expect(sameTaskInput(t, { ...t, goalId: null })).toBe(true);
    expect(sameTaskInput(t, { ...t, goalId: A })).toBe(false);
  });
});

describe("with an archived goal", () => {
  const goals = [
    { id: A, name: "Goal A", archived: false },
    { id: B, name: "Goal B", archived: true },
  ];

  it("offers it only to a task already linked to it", () => {
    const ids = (goalId: string | null) =>
      pickableGoals(goals, goalId).map((g) => g.id);
    expect(ids(null)).toEqual([A]);
    expect(ids(B)).toEqual([A, B]);
  });

  it("lists its time apart from the active rows", () => {
    const { rows, archived } = goalPageRows(
      goals,
      [
        { goal: B, trackedMinutes: 30, sharePercent: 25 },
        { goal: null, trackedMinutes: 90, sharePercent: 75 },
      ],
      [{ goalId: A }, { goalId: null }, {}],
    );
    expect(rows.map((r) => [r.key, r.minutes, r.detail])).toEqual([
      [A, 0, "1 task"],
      ["none", 90, "2 tasks"],
    ]);
    expect(archived.map((r) => [r.key, r.minutes, r.detail])).toEqual([
      [B, 30, "no tasks"],
    ]);
  });
});

describe("goalPageRows", () => {
  const goals = [
    { id: A, name: "Goal A", archived: false },
    { id: B, name: "Goal B", archived: false },
  ];

  it("puts the goal with the most time first", () => {
    const { rows } = goalPageRows(
      goals,
      [
        { goal: A, trackedMinutes: 10, sharePercent: 25 },
        { goal: B, trackedMinutes: 30, sharePercent: 75 },
      ],
      [],
    );
    expect(rows.map((r) => r.key)).toEqual([B, A, "none"]);
  });

  it("claims no time and no task count before they load", () => {
    const { rows } = goalPageRows(goals, undefined, undefined);
    expect(rows.map((r) => [r.minutes, r.detail])).toEqual([
      [null, ""],
      [null, ""],
      [null, ""],
    ]);
  });
});
