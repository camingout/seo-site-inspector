CREATE TYPE "public"."pro_route_analysis_status" AS ENUM('queued', 'running', 'completed', 'partial', 'blocked', 'failed', 'cancelled');
--> statement-breakpoint
CREATE TABLE "pro_route_analyses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "project_id" uuid NOT NULL,
  "submitted_url" text NOT NULL,
  "primary_origin" text,
  "normalized_terminal_url" text,
  "status" "pro_route_analysis_status" DEFAULT 'queued' NOT NULL,
  "schema_version" text DEFAULT '1' NOT NULL,
  "engine_version" text NOT NULL,
  "report" jsonb,
  "summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "error_message" text,
  "attempts" integer DEFAULT 0 NOT NULL,
  "max_attempts" integer DEFAULT 3 NOT NULL,
  "available_at" timestamp with time zone DEFAULT now() NOT NULL,
  "lease_token" uuid,
  "lease_owner" text,
  "lease_expires_at" timestamp with time zone,
  "started_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pro_route_analyses_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX "pro_route_analyses_project_created_idx" ON "pro_route_analyses" USING btree ("project_id","created_at");
--> statement-breakpoint
CREATE INDEX "pro_route_analyses_status_updated_idx" ON "pro_route_analyses" USING btree ("status","updated_at");
--> statement-breakpoint
CREATE INDEX "pro_route_analyses_terminal_url_idx" ON "pro_route_analyses" USING btree ("normalized_terminal_url");
--> statement-breakpoint
CREATE INDEX "pro_route_analyses_queue_idx" ON "pro_route_analyses" USING btree ("status","available_at","created_at");
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ADD CONSTRAINT "pro_route_analyses_attempts_valid" CHECK ("pro_route_analyses"."attempts" >= 0 AND "pro_route_analyses"."max_attempts" BETWEEN 1 AND 10);
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ADD CONSTRAINT "pro_route_analyses_lease_valid" CHECK (
  ("pro_route_analyses"."status" = 'running' AND "pro_route_analyses"."lease_token" IS NOT NULL AND "pro_route_analyses"."lease_owner" IS NOT NULL AND "pro_route_analyses"."lease_expires_at" IS NOT NULL)
  OR
  ("pro_route_analyses"."status" <> 'running' AND "pro_route_analyses"."lease_token" IS NULL AND "pro_route_analyses"."lease_owner" IS NULL AND "pro_route_analyses"."lease_expires_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ADD CONSTRAINT "pro_route_analyses_engine_version_nonempty" CHECK ("pro_route_analyses"."engine_version" <> '');
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ADD CONSTRAINT "pro_route_analyses_schema_version_nonempty" CHECK ("pro_route_analyses"."schema_version" <> '');
--> statement-breakpoint
ALTER TABLE "pro_route_analyses" ADD CONSTRAINT "pro_route_analyses_lifecycle_valid" CHECK (
  (
    "pro_route_analyses"."status" IN ('queued','running')
    AND "pro_route_analyses"."completed_at" IS NULL
  )
  OR
  (
    "pro_route_analyses"."status" IN ('completed','partial','blocked','failed','cancelled')
    AND "pro_route_analyses"."completed_at" IS NOT NULL
  )
);
