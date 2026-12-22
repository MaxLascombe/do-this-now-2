import { describe, expect, it } from "vitest";

import { formatRepeat } from "../format";
import {
  dateString,
  getUserToday,
  isAfterRepeatUntil,
  newSafeDate,
  nextOccurrence,
  projectNextOccurrence,
} from "../helpers";
import { sortTasks } from "../task-sorting";
import {
  dueTodayInput,
  mergeTaskEdits,
  normalizeRepeatMode,
  taskInputSchema,
  taskToInput,
  withNewTaskDefaults,
} from "../task-input";
import {
  applyFullCompletion,
  completeTaskTransition,
  completionEndsTask,
} from "../task-transitions";
import { makeTask } from "./_factories";
import type { TaskInput } from "../task-input";

// 2026-12-13 is a Sunday.
const today = newSafeDate("2026-12-13");
const now = new Date(2026, 11, 13, 15, 0);
const key = (d: Date | undefined) => (d ? dateString(d) : undefined);

describe("isAfterRepeatUntil", () => {
  it("is false without an until date", () => {
    expect(isAfterRepeatUntil(makeTask(), newSafeDate("2099-1-1"))).toBe(false);
  });

  it("an occurrence ON the until date still happens", () => {
    const t = makeTask({ repeatUntil: "2026-12-20" });
    expect(isAfterRepeatUntil(t, newSafeDate("2026-12-20"))).toBe(false);
    expect(isAfterRepeatUntil(t, newSafeDate("2026-12-21"))).toBe(true);
  });

  it("compares calendar days, ignoring time of day", () => {
    const t = makeTask({ repeatUntil: "2026-12-20" });
    expect(isAfterRepeatUntil(t, new Date(2026, 11, 20, 23, 59))).toBe(false);
  });
});

describe("nextOccurrence with repeatUntil", () => {
  it("anchored: next falls on the until date → it still comes back", () => {
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-13",
      repeatUntil: "2026-12-20",
    });
    expect(key(nextOccurrence(t, today))).toBe("2026-12-20");
  });

  it("anchored: next falls the day after → the series ends", () => {
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-13",
      repeatUntil: "2026-12-19",
    });
    expect(nextOccurrence(t, today)).toBeUndefined();
  });

  it("rolling: steps from today, then checks the until date", () => {
    // Due 12-1 but finished today (12-13): rolling weekly → 12-20.
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-1",
      rolling: true,
      timeframeType: "fluid",
      repeatUntil: "2026-12-19",
    });
    expect(nextOccurrence(t, today)).toBeUndefined();
    expect(
      key(nextOccurrence({ ...t, repeatUntil: "2026-12-20" }, today)),
    ).toBe("2026-12-20");
  });

  it("weekday patterns skip to the next matching day before checking", () => {
    // Friday 12-18 → next weekday is Monday 12-21.
    const t = makeTask({
      repeat: "Weekdays",
      due: "2026-12-18",
      repeatUntil: "2026-12-20",
    });
    expect(nextOccurrence(t, today)).toBeUndefined();
  });

  it("projectNextOccurrence stops the Daily Target walk at the until date", () => {
    const t = makeTask({
      repeat: "Daily",
      due: "2026-12-13",
      repeatUntil: "2026-12-15",
    });
    const walk: string[] = [];
    let due: Date | undefined = newSafeDate(t.due);
    while (due) {
      walk.push(dateString(due));
      due = projectNextOccurrence(t, due, today);
    }
    expect(walk).toEqual(["2026-12-13", "2026-12-14", "2026-12-15"]);
  });
});

describe("timezone edges (server passes the user tz day)", () => {
  // 02:00 UTC on 12-14: still 12-13 in New York (+300), already 12-14 in Tokyo (-540).
  const instant = new Date(Date.UTC(2026, 11, 14, 2, 0));
  const rollingDaily = makeTask({
    repeat: "Daily",
    due: "2026-12-13",
    rolling: true,
    timeframeType: "fluid",
    timeFrame: 10,
    repeatUntil: "2026-12-14",
  });

  it("New York: next is 12-14, on the until date → reschedules", () => {
    const { todayDate } = getUserToday(300, instant);
    const r = completeTaskTransition(rollingDaily, instant, todayDate);
    expect(r.kind).toBe("finish-and-reschedule");
    if (r.kind === "finish-and-reschedule")
      expect(r.nextTask.due).toBe("2026-12-14");
  });

  it("Tokyo: next is 12-15, past the until date → series ends", () => {
    const { todayDate } = getUserToday(-540, instant);
    expect(completeTaskTransition(rollingDaily, instant, todayDate).kind).toBe(
      "finish-and-delete",
    );
  });
});

describe("completion ends the series", () => {
  it("completeTaskTransition finishes-and-deletes the last occurrence", () => {
    const t = makeTask({
      repeat: "Daily",
      due: "2026-12-13",
      repeatUntil: "2026-12-13",
    });
    expect(completeTaskTransition(t, now, today).kind).toBe(
      "finish-and-delete",
    );
  });

  it("subtasks still advance before the series can end", () => {
    const t = makeTask({
      repeat: "Daily",
      due: "2026-12-13",
      repeatUntil: "2026-12-13",
      subtasks: [
        { title: "a", done: false },
        { title: "b", done: false },
      ],
    });
    expect(completeTaskTransition(t, now, today).kind).toBe("advance-subtask");
    expect(completionEndsTask(t, now, today)).toBe(false);
  });

  it("fluid: one history row with the session, row deleted", () => {
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-13",
      timeframeType: "fluid",
      timeFrame: 30,
      measurementCount: 3,
      repeatUntil: "2026-12-19",
    });
    const r = applyFullCompletion({ task: t, actualSeconds: 1500, now, today });
    expect(r.completions).toBe(1);
    expect(r.actualSecondsPerRow).toBe(1500);
    expect(r.nextTask).toBeNull();
    expect(completionEndsTask(t, now, today, 1500)).toBe(true);
  });

  it("fluid before the last occurrence still reschedules", () => {
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-13",
      timeframeType: "fluid",
      timeFrame: 30,
      repeatUntil: "2026-12-20",
    });
    const r = applyFullCompletion({ task: t, actualSeconds: 1500, now, today });
    expect(r.nextTask?.due).toBe("2026-12-20");
    expect(r.nextTask?.repeatUntil).toBe("2026-12-20");
  });

  it("rolling fluid ends from today, even when finished early", () => {
    const t = makeTask({
      repeat: "Custom",
      repeatUnit: "day",
      repeatInterval: 3,
      due: "2026-12-14",
      rolling: true,
      timeframeType: "fluid",
      timeFrame: 10,
      repeatUntil: "2026-12-15",
    });
    // Finished 12-13 → next would be 12-16 > 12-15.
    expect(
      applyFullCompletion({ task: t, actualSeconds: 600, now, today }).nextTask,
    ).toBeNull();
  });

  it("a Child (no time of its own) ends the same way", () => {
    const t = makeTask({
      repeat: "Daily",
      due: "2026-12-13",
      timeFrame: 0,
      timekeeperId: "keeper",
      repeatUntil: "2026-12-13",
    });
    const r = applyFullCompletion({ task: t, actualSeconds: 0, now, today });
    expect(r.completions).toBe(1);
    expect(r.nextTask).toBeNull();
  });

  it("fixed, single completion on the last occurrence: full session, deleted", () => {
    const t = makeTask({
      repeat: "Daily",
      due: "2026-12-13",
      timeframeType: "fixed",
      timeFrame: 30,
      repeatUntil: "2026-12-13",
    });
    // 40 min against a 30 min target: like a one-off fixed task, all of it counts.
    const r = applyFullCompletion({ task: t, actualSeconds: 2400, now, today });
    expect(r.completions).toBe(1);
    expect(r.actualSecondsPerRow).toBe(2400);
    expect(r.carryoverSeconds).toBe(0);
    expect(r.nextTask).toBeNull();
  });
});

describe("fixed catch-up (several occurrences at once)", () => {
  const fixedDaily = (repeatUntil: string | null) =>
    makeTask({
      repeat: "Daily",
      due: "2026-12-10",
      timeframeType: "fixed",
      timeFrame: 30,
      repeatUntil,
    });

  it("catch-up that stays inside the series advances as usual", () => {
    // 3.5 targets: 12-10, 12-11, 12-12 done → due 12-13, 15 min carried.
    const r = applyFullCompletion({
      task: fixedDaily("2026-12-13"),
      actualSeconds: 3.5 * 1800,
      now,
      today,
    });
    expect(r.completions).toBe(3);
    expect(r.nextTask?.due).toBe("2026-12-13");
    expect(r.nextTask?.timerAccumulatedSeconds).toBe(900);
  });

  it("catch-up that reaches the until date exactly ends the series", () => {
    // 4 targets cover 12-10..12-13; the next (12-14) is past the until date.
    const r = applyFullCompletion({
      task: fixedDaily("2026-12-13"),
      actualSeconds: 4 * 1800,
      now,
      today,
    });
    expect(r.completions).toBe(4);
    expect(r.actualSecondsPerRow).toBe(1800);
    expect(r.nextTask).toBeNull();
  });

  it("catch-up past the until date credits only the remaining occurrences", () => {
    // 6.5 targets, but only 12-10..12-12 exist: 3 rows share the whole session.
    const r = applyFullCompletion({
      task: fixedDaily("2026-12-12"),
      actualSeconds: 6.5 * 1800,
      now,
      today,
    });
    expect(r.completions).toBe(3);
    expect(r.actualSecondsPerRow * r.completions).toBe(6.5 * 1800);
    expect(r.carryoverSeconds).toBe(0);
    expect(r.nextTask).toBeNull();
    expect(
      completionEndsTask(fixedDaily("2026-12-12"), now, today, 6.5 * 1800),
    ).toBe(true);
  });

  it("no until date: catch-up is unchanged", () => {
    const r = applyFullCompletion({
      task: fixedDaily(null),
      actualSeconds: 6.5 * 1800,
      now,
      today,
    });
    expect(r.completions).toBe(6);
    expect(r.nextTask?.due).toBe("2026-12-16");
  });
});

describe('ranking: the last occurrence earns the "won\'t come back" flags', () => {
  it("ranks like a one-off once its series is about to end", () => {
    const ending = makeTask({
      id: "ending",
      repeat: "Daily",
      due: "2026-12-13",
      timeFrame: 30,
      repeatUntil: "2026-12-13",
    });
    const ongoing = makeTask({
      id: "ongoing",
      repeat: "Daily",
      due: "2026-12-13",
      timeFrame: 30,
    });
    const list = [ongoing, ending];
    sortTasks(list, today, now);
    expect(list.map((t) => t.id)).toEqual(["ending", "ongoing"]);
  });
});

const input = (over: Partial<TaskInput> = {}): TaskInput =>
  ({
    ...taskToInput(
      makeTask({ repeat: "Weekly", due: "2026-12-13", timeFrame: 30 }),
    ),
    ...over,
  }) as TaskInput;

describe("validation and normalization", () => {
  it("accepts an until date on or after the due date", () => {
    expect(
      taskInputSchema.safeParse(input({ repeatUntil: "2026-12-13" })).success,
    ).toBe(true);
    expect(
      taskInputSchema.safeParse(input({ repeatUntil: "2027-1-1" })).success,
    ).toBe(true);
  });

  it("rejects an until date before the due date", () => {
    const r = taskInputSchema.safeParse(input({ repeatUntil: "2026-12-12" }));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].path).toEqual(["repeatUntil"]);
  });

  it("rejects a malformed until date", () => {
    expect(
      taskInputSchema.safeParse(input({ repeatUntil: "2026-02-30" })).success,
    ).toBe(false);
  });

  it("ignores the order check on a one-off (the save path clears it)", () => {
    const r = taskInputSchema.safeParse(
      input({ repeat: "No Repeat", repeatUntil: "2026-1-1" }),
    );
    expect(r.success).toBe(true);
  });

  it("stays absent when an older client leaves it out", () => {
    const { repeatUntil: _r, ...legacy } = input();
    const r = taskInputSchema.safeParse(legacy);
    expect(r.success && r.data.repeatUntil).toBeUndefined();
  });

  it("a new task defaults to no until date", () => {
    const { repeatUntil: _r, ...body } = input();
    expect(withNewTaskDefaults(body)).toMatchObject({ repeatUntil: null });
  });

  it('normalizeRepeatMode clears it for "No Repeat", keeps it otherwise', () => {
    expect(
      normalizeRepeatMode(
        input({ repeat: "No Repeat", repeatUntil: "2027-1-1" }),
        {
          isKeeper: false,
        },
      ).repeatUntil,
    ).toBeNull();
    expect(
      normalizeRepeatMode(input({ repeatUntil: "2027-1-1" }), {
        isKeeper: false,
      }).repeatUntil,
    ).toBe("2027-1-1");
  });

  it('"Due today" drops an until date the move jumps past', () => {
    const t = makeTask({
      repeat: "Weekly",
      due: "2026-12-1",
      timeFrame: 30,
      repeatUntil: "2026-12-5",
    });
    expect(dueTodayInput(t, now).repeatUntil).toBeNull();
    expect(
      dueTodayInput({ ...t, repeatUntil: "2026-12-31" }, now).repeatUntil,
    ).toBe("2026-12-31");
  });
});

describe("mergeTaskEdits groups repeatUntil with the repeat rule", () => {
  const base = input();

  it("takes the server's until date when the user left the repeat alone", () => {
    const latest = input({ repeatUntil: "2027-1-1" });
    const edited = input({ title: "Mine" });
    expect(mergeTaskEdits(base, edited, latest)).toMatchObject({
      title: "Mine",
      repeatUntil: "2027-1-1",
    });
  });

  it("keeps the user's until date and the server's repeat change doesn't split it", () => {
    const edited = input({ repeatUntil: "2027-1-1" });
    const latest = input({ repeat: "Daily" });
    expect(mergeTaskEdits(base, edited, latest)).toMatchObject({
      repeat: "Weekly",
      repeatUntil: "2027-1-1",
    });
  });

  it("a padded and an unpadded until date are the same day", () => {
    const b = input({ repeatUntil: "2027-1-1" });
    const edited = input({ repeatUntil: "2027-01-01" });
    const latest = input({ repeatUntil: "2027-2-1" });
    expect(mergeTaskEdits(b, edited, latest).repeatUntil).toBe("2027-2-1");
  });
});

describe("formatRepeat appends the until date", () => {
  const ref = newSafeDate("2026-12-13");
  it('this year: "until Mar 3"', () => {
    expect(formatRepeat("Weekly", 1, "day", [], false, "2026-12-20", ref)).toBe(
      "weekly until Dec 20",
    );
  });
  it("another year adds the year, after the rolling marker", () => {
    expect(formatRepeat("Daily", 1, "day", [], true, "2027-3-3", ref)).toBe(
      "daily · rolling until Mar 3, 2027",
    );
  });
  it("a one-off has no label even with a stale until date", () => {
    expect(
      formatRepeat("No Repeat", 1, "day", [], false, "2027-3-3", ref),
    ).toBeNull();
  });
});
