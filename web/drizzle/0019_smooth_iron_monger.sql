ALTER TABLE "tasks" ALTER COLUMN "timeframe_type" SET DEFAULT 'fluid';--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "rolling" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- One-off tasks no longer choose Fluid/Fixed (ADR-0008): store them as fluid,
-- except Keepers, which must stay fixed for their children.
UPDATE "tasks" SET "timeframe_type" = 'fluid'
WHERE "repeat" = 'No Repeat'
  AND "timeframe_type" = 'fixed'
  AND "id" NOT IN (SELECT "timekeeper_id" FROM "tasks" WHERE "timekeeper_id" IS NOT NULL);
