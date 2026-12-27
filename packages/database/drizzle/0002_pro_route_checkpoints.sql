ALTER TABLE "pro_route_analyses" ADD COLUMN "checkpoint" jsonb;
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ALTER COLUMN "max_attempts" SET DEFAULT 10;
--> statement-breakpoint
UPDATE "pro_route_analyses" SET "max_attempts" = 10 WHERE "max_attempts" = 3;
