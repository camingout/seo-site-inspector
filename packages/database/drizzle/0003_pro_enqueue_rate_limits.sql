CREATE TABLE "pro_route_enqueue_limits" (
  "ip_hash" text PRIMARY KEY NOT NULL,
  "window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
  "request_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "pro_route_enqueue_limits_count_valid" CHECK ("pro_route_enqueue_limits"."request_count" >= 0)
);
