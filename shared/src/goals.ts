import { z } from "zod";

// Goals (CONTEXT.md): what the user's time is for. A task links to one Goal
// or to none, which means it doesn't pertain to any of them.

export type Goal = {
  id: string;
  name: string;
  archived: boolean;
};

export const MAX_GOAL_NAME = 60;

export const goalNameSchema = z
  .string()
  .trim()
  .min(1, "Name the goal")
  .max(MAX_GOAL_NAME, `Keep the name under ${MAX_GOAL_NAME} characters`);

export const goalCreateSchema = z.object({ name: goalNameSchema });
export const goalUpdateSchema = z.object({
  name: goalNameSchema.optional(),
  archived: z.boolean().optional(),
});
export type GoalUpdate = z.infer<typeof goalUpdateSchema>;

// The goals the task form offers: the active ones, plus an archived one the
// task is already linked to, so its choice stays visible.
export const pickableGoals = (
  goals: ReadonlyArray<Goal>,
  goalId: string | null | undefined,
): Array<Goal> => goals.filter((g) => !g.archived || g.id === goalId);

// Time per goal as the Goals page reads it. `goal` is null for tasks with no
// goal.
export type GoalTime = {
  goal: string | null;
  trackedMinutes: number;
  sharePercent: number;
};

export const GOAL_TIME_DAYS = 90;

export type GoalRow = {
  key: string;
  // Absent on the No goal row, which can't be edited.
  goal?: Goal;
  name: string;
  detail: string;
  // Null until the time has loaded.
  minutes: number | null;
  percent: number;
};

// The Goals page, one source for web and mobile: active goals by time, then
// No goal; archived goals apart.
export function goalPageRows(
  goals: ReadonlyArray<Goal>,
  time: ReadonlyArray<GoalTime> | undefined,
  tasks: ReadonlyArray<{ goalId?: string | null }> | undefined,
): { rows: Array<GoalRow>; archived: Array<GoalRow> } {
  const row = (goal?: Goal): GoalRow => {
    const id = goal?.id ?? null;
    const t = time?.find((x) => x.goal === id);
    const count = tasks?.filter((x) => (x.goalId ?? null) === id).length;
    return {
      key: id ?? "none",
      goal,
      name: goal?.name ?? "No goal",
      detail:
        count === undefined
          ? ""
          : count === 0
            ? "no tasks"
            : `${count} task${count === 1 ? "" : "s"}`,
      minutes: time ? (t?.trackedMinutes ?? 0) : null,
      percent: t?.sharePercent ?? 0,
    };
  };
  const byTime = (a: GoalRow, b: GoalRow) =>
    (b.minutes ?? 0) - (a.minutes ?? 0);
  const of = (archived: boolean) =>
    goals
      .filter((g) => g.archived === archived)
      .map(row)
      .sort(byTime);
  return {
    rows: [...of(false), row()],
    archived: of(true),
  };
}
