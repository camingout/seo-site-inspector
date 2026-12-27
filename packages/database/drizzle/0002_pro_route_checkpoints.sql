ALTER TABLE "pro_route_analyses" ADD COLUMN "checkpoint" jsonb;
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ALTER COLUMN "max_attempts" SET DEFAULT 10;
