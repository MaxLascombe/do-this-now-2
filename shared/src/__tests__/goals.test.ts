import { describe, expect, it } from "vitest";

import { goalPageRows, pickableGoals, resolveLink, toggleLink } from "../goals";
import {
  mergeTaskEdits,
  sameTaskInput,
  taskInputSchema,
  taskToInput,
} from "../task-input";
import { makeTask } from "./_factories";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const stored = { goalId: A, upkeep: false };

describe("resolveLink", () => {
  it("keeps the stored link when a client sends neither field", () => {
    expect(resolveLink({}, stored)).toEqual(stored);
    expect(resolveLink({}, { goalId: null, upkeep: true })).toEqual({
      goalId: null,
      upkeep: true,
    });
  });

  it("never yields both a goal and upkeep", () => {
    expect(resolveLink({ upkeep: true }, stored)).toEqual({
      goalId: null,
      upkeep: true,
    });
    expect(resolveLink({ goalId: B }, { goalId: null, upkeep: true })).toEqual({
      goalId: B,
      upkeep: false,
    });
  });

  it("clears to unclassified", () => {
    expect(resolveLink({ goalId: null, upkeep: false }, stored)).toEqual({
      goalId: null,
      upkeep: false,
    });
  });
});

describe("task input with a link", () => {
  const input = (over = {}) => ({
    ...taskToInput(makeTask({ timeFrame: 10 })),
    ...over,
  });

  it("rejects upkeep together with a goal", () => {
    const r = taskInputSchema.safeParse(input({ goalId: A, upkeep: true }));
    expect(r.success).toBe(false);
  });

  it("leaves the link out for a task cached before goals existed", () => {
    const sent = JSON.parse(JSON.stringify(taskToInput(makeTask())));
    expect(sent).not.toHaveProperty("goalId");
    expect(sent).not.toHaveProperty("upkeep");
  });

  it("merges goal and upkeep as one choice", () => {
    const base = input({ goalId: null, upkeep: false });
    // Claude linked it to a goal meanwhile; the user only renamed it.
    expect(
      mergeTaskEdits(
        base,
        { ...base, title: "New" },
        { ...base, goalId: A, upkeep: false },
      ),
    ).toMatchObject({ title: "New", goalId: A, upkeep: false });
    // The user chose upkeep: that wins whole, with no goal left beside it.
    expect(
      mergeTaskEdits(
        base,
        { ...base, upkeep: true },
        { ...base, goalId: A, upkeep: false },
      ),
    ).toMatchObject({ goalId: null, upkeep: true });
  });

  it("treats a new link as a change the edit form must show", () => {
    const t = makeTask();
    expect(sameTaskInput(t, { ...t, upkeep: false, goalId: null })).toBe(true);
    expect(sameTaskInput(t, { ...t, goalId: A })).toBe(false);
  });
});

describe("toggleLink", () => {
  const upkeep = { goalId: null, upkeep: true };
  it("picks one link at a time, and a second tap clears it", () => {
    expect(toggleLink(stored, upkeep)).toEqual(upkeep);
    expect(toggleLink(upkeep, stored)).toEqual(stored);
    expect(toggleLink(stored, stored)).toEqual({ goalId: null, upkeep: false });
  });
});

describe("with an archived goal", () => {
  const goals = [
    { id: A, name: "Goal A", archived: false },
    { id: B, name: "Goal B", archived: true },
  ];

  it("offers it only to a task already linked to it", () => {
    const ids = (goalId: string | null) =>
      pickableGoals(goals, { goalId, upkeep: false }).map((g) => g.id);
    expect(ids(null)).toEqual([A]);
    expect(ids(B)).toEqual([A, B]);
  });

  it("lists its time apart from the active rows", () => {
    const { rows, archived } = goalPageRows(
      goals,
      [
        { goal: B, trackedMinutes: 30, sharePercent: 25 },
        { goal: "upkeep", trackedMinutes: 90, sharePercent: 75 },
      ],
      [{ goalId: A }, { upkeep: true }, { upkeep: true }, {}],
    );
    expect(rows.map((r) => [r.key, r.minutes, r.detail])).toEqual([
      [A, 0, "1 task"],
      ["upkeep", 90, "2 tasks · necessary, serves no goal"],
      ["unclassified", 0, "1 task · ask Claude to suggest links"],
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
    expect(rows.map((r) => r.key)).toEqual([B, A, "upkeep", "unclassified"]);
  });

  it("claims no time and no task count before they load", () => {
    const { rows } = goalPageRows(goals, undefined, undefined);
    expect(rows.map((r) => [r.minutes, r.detail])).toEqual([
      [null, ""],
      [null, ""],
      [null, "necessary, serves no goal"],
      [null, "ask Claude to suggest links"],
    ]);
  });
});
