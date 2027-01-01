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
