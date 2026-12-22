import { describe, expect, it } from "vitest";

import { getUserLocalNow, getUserToday } from "../helpers";
import { resolveJumpBack } from "../jump-back";
import {
  dueOnOrBeforeToday,
  isVisibleInTopTasks,
  showsInTopTasks,
  sortTasks,
} from "../task-sorting";
import type { Task } from "../types";
import { makeTask } from "./_factories";

// "A task due today whose time hasn't come yet still counts as today":
// it shows in the Top Tasks and ranks ahead of every task due tomorrow or
// later (CONTEXT.md "Top Tasks", "Surface").

const today = new Date(2026, 4, 15); // 2026-05-15, local midnight
const at = (h: number, m = 0) => new Date(2026, 4, 15, h, m);

// Top Tasks as the server builds it: Surface gate, snooze filter, rank.
const topTasks = (tasks: Task[], now: Date, day = today): string[] => {
  const visible = tasks.filter((t) => isVisibleInTopTasks(t, day, 14, now));
  sortTasks(visible, day, now);
  return visible.map((t) => t.id);
};

const laterToday = (over: Partial<Task> = {}) =>
  makeTask({ id: "A", due: "2026-5-15", dueTime: "18:00", ...over });
const tomorrow = (over: Partial<Task> = {}) =>
  makeTask({ id: "B", due: "2026-5-16", dueTime: "09:00", ...over });

describe("later-today task vs tomorrow (the reported bug)", () => {
  it("A (today 18:00) is visible and ranks before B (tomorrow 09:00) at 14:00", () => {
    expect(topTasks([tomorrow(), laterToday()], at(14))).toEqual(["A", "B"]);
  });

  it('with surface "due" on A, A is visible at 14:00 and B is hidden', () => {
    const a = laterToday({ surface: "due", canDoEarly: false });
    const b = tomorrow({ surface: "due", canDoEarly: false });
    expect(topTasks([b, a], at(14))).toEqual(["A"]);
  });

  it('surface "due" on A only, "anytime" on B: A still leads', () => {
    const a = laterToday({ surface: "due", canDoEarly: false });
    expect(topTasks([tomorrow(), a], at(14))).toEqual(["A", "B"]);
  });

  // These failed before the fix: A shared the not-yet-due tier with B, so
  // the timer and quick-win tie-breakers could lift B above it.
  it("a tomorrow task with logged time does not outrank A", () => {
    const b = tomorrow({ timerAccumulatedSeconds: 600 });
    expect(topTasks([b, laterToday()], at(14))).toEqual(["A", "B"]);
  });

  it("a tomorrow quick win does not outrank A", () => {
    const b = tomorrow({ timeFrame: 2 });
    const a = laterToday({ timeFrame: 30 });
    expect(topTasks([b, a], at(14))).toEqual(["A", "B"]);
  });

  it("a tomorrow task with no due-time does not outrank A", () => {
    const b = tomorrow({ dueTime: null, timerAccumulatedSeconds: 60 });
    expect(topTasks([b, laterToday()], at(14))).toEqual(["A", "B"]);
  });
});

describe("order within today is unchanged", () => {
  it("everything due now still ranks above a later-today task", () => {
    const tasks = [
      laterToday({ timerAccumulatedSeconds: 600, timeFrame: 2 }),
      makeTask({ id: "plain-today", due: "2026-5-15" }),
      makeTask({ id: "overdue", due: "2026-5-10" }),
      makeTask({ id: "timed-passed", due: "2026-5-15", dueTime: "09:00" }),
    ];
    expect(topTasks(tasks, at(14))).toEqual([
      "timed-passed",
      "overdue",
      "plain-today",
      "A",
    ]);
  });

  it("a strict later-today task ranks below a non-strict task due now", () => {
    const tasks = [
      laterToday({ strictDeadline: true }),
      makeTask({ id: "plain-today", due: "2026-5-15" }),
    ];
    expect(topTasks(tasks, at(14))).toEqual(["plain-today", "A"]);
  });

  it("once its time passes, A jumps to the passed-time tier", () => {
    const tasks = [
      makeTask({ id: "plain-today", due: "2026-5-15", strictDeadline: true }),
      laterToday(),
    ];
    expect(topTasks(tasks, at(18))).toEqual(["A", "plain-today"]);
  });
});

describe("strict vs non-strict", () => {
  it("a strict tomorrow task does not outrank a non-strict later-today task", () => {
    const b = tomorrow({ strictDeadline: true });
    expect(topTasks([b, laterToday()], at(14))).toEqual(["A", "B"]);
  });

  it("a strict later-today task ranks before a non-strict one (by time, then flags)", () => {
    const tasks = [
      laterToday({ id: "A-late", dueTime: "20:00" }),
      laterToday({ id: "A-strict", strictDeadline: true }),
      tomorrow({ strictDeadline: true }),
    ];
    expect(topTasks(tasks, at(14))).toEqual(["A-strict", "A-late", "B"]);
  });
});

describe("just before midnight", () => {
  it("at 23:59 a 23:59-due task is due now and a tomorrow 00:01 task still trails", () => {
    const a = laterToday({ dueTime: "23:59" });
    const b = tomorrow({ dueTime: "00:01", timerAccumulatedSeconds: 60 });
    expect(topTasks([b, a], at(23, 59))).toEqual(["A", "B"]);
  });

  it("at 23:58 a 23:59 task is not due yet but still beats tomorrow 00:00", () => {
    const a = laterToday({
      dueTime: "23:59",
      surface: "due",
      canDoEarly: false,
    });
    const b = tomorrow({ dueTime: "00:00", timeFrame: 2 });
    expect(topTasks([b, a], at(23, 58))).toEqual(["A", "B"]);
  });

  it("after midnight yesterday 23:59 is overdue and leads", () => {
    const nextDay = new Date(2026, 4, 16);
    const a = laterToday({ dueTime: "23:59" });
    const b = tomorrow({ dueTime: "09:00", strictDeadline: true });
    expect(topTasks([b, a], new Date(2026, 4, 16, 0, 1), nextDay)).toEqual([
      "A",
      "B",
    ]);
  });
});

describe("day boundaries follow the client tz offset (server path)", () => {
  // The server runs in UTC and resolves "today"/"now" from the
  // X-Tz-Offset header (minutes west of UTC), exactly like listTopTasks.
  const serverTop = (tasks: Task[], instant: Date, tzOffsetMin: number) => {
    const { todayDate } = getUserToday(tzOffsetMin, instant);
    const localNow = getUserLocalNow(tzOffsetMin, instant);
    const visible = tasks.filter((t) => showsInTopTasks(t, todayDate, 14));
    sortTasks(visible, todayDate, localNow);
    return visible.map((t) => t.id);
  };

  it("New York 14:00 (UTC 19:00): A visible and first", () => {
    const instant = new Date(Date.UTC(2026, 4, 15, 18, 0)); // EDT = UTC-4
    const a = laterToday({ surface: "due", canDoEarly: false });
    const b = tomorrow({ timeFrame: 2 });
    expect(serverTop([b, a], instant, 240)).toEqual(["A", "B"]);
  });

  it("New York 21:00 is already tomorrow in UTC: A still today, B still tomorrow", () => {
    const instant = new Date(Date.UTC(2026, 4, 16, 1, 0)); // 21:00 EDT on 5-15
    const a = laterToday({
      dueTime: "22:00",
      surface: "due",
      canDoEarly: false,
    });
    const b = tomorrow({ surface: "due", canDoEarly: false });
    // UTC-day math would see "5-16": A overdue-ish and B visible. Local
    // math keeps B hidden (once-due, tomorrow) and A visible.
    expect(serverTop([b, a], instant, 240)).toEqual(["A"]);
  });

  it("Tokyo 08:00 is still yesterday in UTC: A visible, B ranked after", () => {
    const instant = new Date(Date.UTC(2026, 4, 14, 23, 0)); // 08:00 JST on 5-15
    const a = laterToday({ surface: "due", canDoEarly: false });
    const b = tomorrow({ timerAccumulatedSeconds: 600 });
    expect(serverTop([b, a], instant, -540)).toEqual(["A", "B"]);
  });
});

describe("Jump Back In agrees with the Top Tasks", () => {
  it("a later-today once-due task resumes; a tomorrow once-due one waits", () => {
    const a = laterToday({ surface: "due", canDoEarly: false });
    const b = tomorrow({ surface: "due", canDoEarly: false });
    const items = resolveJumpBack(["B", "A"], [b, a], today, 14, at(14));
    expect(items.map((i) => i.id)).toEqual(["A"]);
  });
});

describe("dueOnOrBeforeToday", () => {
  it("ignores the due-time", () => {
    expect(dueOnOrBeforeToday(laterToday({ dueTime: "23:59" }), today)).toBe(
      true,
    );
    expect(dueOnOrBeforeToday(tomorrow({ dueTime: "00:00" }), today)).toBe(
      false,
    );
    expect(dueOnOrBeforeToday(makeTask({ due: "2026-5-1" }), today)).toBe(true);
  });
});
