import { describe, expect, it } from "vitest";

import { resolveLink } from "../goals";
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
