ALTER TABLE "tasks" ADD COLUMN "snooze_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- Backfill: snoozes logged since the task's last completion (the current occurrence).
UPDATE "tasks" SET "snooze_count" = c."n"
FROM (
  SELECT e."task_id", count(*)::integer AS "n"
  FROM "task_events" e
  WHERE e."kind" = 'snoozed'
    AND e."task_id" IS NOT NULL
    AND e."at" > coalesce(
      (SELECT max(h."completed_at") FROM "history" h WHERE h."task_id" = e."task_id"),
      '-infinity'::timestamptz
    )
  GROUP BY e."task_id"
) c
WHERE "tasks"."id" = c."task_id";
