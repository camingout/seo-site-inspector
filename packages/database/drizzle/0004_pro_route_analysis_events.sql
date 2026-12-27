CREATE TABLE "pro_route_analysis_events" (
  "id" bigserial PRIMARY KEY NOT NULL,
  "analysis_id" uuid NOT NULL REFERENCES "pro_route_analyses"("id") ON DELETE CASCADE,
  "invocation_id" text NOT NULL,
  "event" text NOT NULL,
  "level" text NOT NULL DEFAULT 'info',
  "message" text NOT NULL,
  "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "duration_ms" integer,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "pro_route_analysis_events_level_valid" CHECK ("level" IN ('info','warning','error')),
  CONSTRAINT "pro_route_analysis_events_duration_valid" CHECK ("duration_ms" IS NULL OR "duration_ms" >= 0)
);
CREATE INDEX "pro_route_analysis_events_analysis_id_id_idx"
  ON "pro_route_analysis_events" ("analysis_id", "id");
CREATE INDEX "pro_route_analysis_events_invocation_id_idx"
  ON "pro_route_analysis_events" ("invocation_id");
