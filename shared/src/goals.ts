import { z } from "zod";

// Goals (CONTEXT.md): what the user's time is for. A task links to one Goal,
// or is Upkeep, or is Unclassified.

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

// How a task's link is stored: a Goal id, or the Upkeep flag, never both.
// Neither means Unclassified.
export type TaskLink = { goalId: string | null; upkeep: boolean };

export const UNCLASSIFIED: TaskLink = { goalId: null, upkeep: false };

// Rows and snapshots from before the columns existed have neither field.
export const linkOf = (t: {
  goalId?: string | null;
  upkeep?: boolean | null;
}): TaskLink => ({ goalId: t.goalId ?? null, upkeep: t.upkeep ?? false });

export const isClassified = (link: TaskLink) =>
  link.goalId !== null || link.upkeep;

// What a save means for the link. A client that predates goals sends neither
// field and keeps what's stored; a client that sends one replaces the other.
export function resolveLink(
  input: { goalId?: string | null; upkeep?: boolean },
  stored: TaskLink,
): TaskLink {
  if (input.upkeep === true) return { goalId: null, upkeep: true };
  if (input.goalId !== undefined)
    return { goalId: input.goalId, upkeep: false };
  if (input.upkeep === false) return { goalId: stored.goalId, upkeep: false };
  return stored;
}

// Tapping a chip in the task form: picks it, or clears it when already on.
export const toggleLink = (link: TaskLink, pick: TaskLink): TaskLink =>
  link.goalId === pick.goalId && link.upkeep === pick.upkeep
    ? UNCLASSIFIED
    : pick;

// The goals the task form offers: the active ones, plus an archived one the
// task is already linked to, so its choice stays visible.
export const pickableGoals = (
  goals: ReadonlyArray<Goal>,
  link: TaskLink,
): Array<Goal> => goals.filter((g) => !g.archived || g.id === link.goalId);

// Time per goal as the Goals page reads it. `goal` is a goal id, 'upkeep' or
// 'unclassified'.
export type GoalTime = {
  goal: string;
  trackedMinutes: number;
  sharePercent: number;
};

export const GOAL_TIME_DAYS = 90;

export type GoalRow = {
  key: string;
  // Absent on the Upkeep and Not classified rows, which can't be edited.
  goal?: Goal;
  name: string;
  detail: string;
  // Null until the time has loaded.
  minutes: number | null;
  percent: number;
};

// The Goals page, one source for web and mobile: active goals by time, then
// Upkeep, then Not classified; archived goals apart.
export function goalPageRows(
  goals: ReadonlyArray<Goal>,
  time: ReadonlyArray<GoalTime> | undefined,
  tasks:
    | ReadonlyArray<{ goalId?: string | null; upkeep?: boolean }>
    | undefined,
): { rows: Array<GoalRow>; archived: Array<GoalRow> } {
  const row = (key: string, name: string, extra: string, goal?: Goal) => {
    const t = time?.find((x) => x.goal === key);
    const count = (tasks ?? []).filter((task) => {
      const { goalId, upkeep } = linkOf(task);
      return key === (upkeep ? "upkeep" : (goalId ?? "unclassified"));
    }).length;
    const counted = !tasks
      ? ""
      : count === 0
        ? "no tasks"
        : `${count} task${count === 1 ? "" : "s"}`;
    return {
      key,
      goal,
      name,
      detail: [counted, extra].filter(Boolean).join(" · "),
      minutes: time ? (t?.trackedMinutes ?? 0) : null,
      percent: t?.sharePercent ?? 0,
    };
  };
  const byTime = (a: GoalRow, b: GoalRow) =>
    (b.minutes ?? 0) - (a.minutes ?? 0);
  const of = (archived: boolean) =>
    goals
      .filter((g) => g.archived === archived)
      .map((g) => row(g.id, g.name, "", g))
      .sort(byTime);
  return {
    rows: [
      ...of(false),
      row("upkeep", "Upkeep", "necessary, serves no goal"),
      row("unclassified", "Not classified", "ask Claude to suggest links"),
    ],
    archived: of(true),
  };
}
