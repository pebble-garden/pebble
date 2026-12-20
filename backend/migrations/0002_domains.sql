CREATE TABLE "blocks" (
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blocks_blocker_id_blocked_id_pk" PRIMARY KEY("blocker_id","blocked_id"),
	CONSTRAINT "blocks_not_self_check" CHECK ("blocks"."blocker_id" <> "blocks"."blocked_id")
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_a" uuid NOT NULL,
	"user_b" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"initiated_by" uuid NOT NULL,
	"mode" text,
	"revoked_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"responded_at" timestamp (3) with time zone,
	CONSTRAINT "connections_order_check" CHECK ("connections"."user_a" < "connections"."user_b"),
	CONSTRAINT "connections_status_check" CHECK ("connections"."status" in ('pending', 'accepted')),
	CONSTRAINT "connections_initiator_check" CHECK ("connections"."initiated_by" in ("connections"."user_a", "connections"."user_b")),
	CONSTRAINT "connections_mode_check" CHECK ("connections"."mode" in ('friends', 'dating'))
);
--> statement-breakpoint
CREATE TABLE "sent_connection_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sent_connection_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversation_participants" (
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"last_read_seq" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "conversation_participants_conversation_id_user_id_pk" PRIMARY KEY("conversation_id","user_id"),
	CONSTRAINT "conversation_participants_last_read_seq_check" CHECK ("conversation_participants"."last_read_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_a" uuid NOT NULL,
	"user_b" uuid NOT NULL,
	"last_seq" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_order_check" CHECK ("conversations"."user_a" < "conversations"."user_b"),
	CONSTRAINT "conversations_last_seq_check" CHECK ("conversations"."last_seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" bigint NOT NULL,
	"sender_id" uuid NOT NULL,
	"body" text NOT NULL,
	"client_request_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "messages_seq_check" CHECK ("messages"."seq" > 0),
	CONSTRAINT "messages_body_check" CHECK (char_length("messages"."body") between 1 and 2000 and "messages"."body" ~ '\S')
);
--> statement-breakpoint
CREATE TABLE "dating_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"gender" text DEFAULT '' NOT NULL,
	"sexuality" text DEFAULT '' NOT NULL,
	"intent" text DEFAULT '' NOT NULL,
	"style" text DEFAULT '' NOT NULL,
	"height_inches" smallint,
	"show_gender" boolean DEFAULT false NOT NULL,
	"show_sexuality" boolean DEFAULT false NOT NULL,
	"show_height" boolean DEFAULT false NOT NULL,
	"clarified_targets" text[] DEFAULT '{}' NOT NULL,
	"targets_anyone" boolean DEFAULT false NOT NULL,
	"target_genders" text[] DEFAULT '{}' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"age_min" smallint,
	"age_max" smallint,
	"radius_miles" smallint,
	"search_location_id" uuid,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dating_profiles_revision_check" CHECK ("dating_profiles"."revision" >= 0),
	CONSTRAINT "dating_profiles_labels_check" CHECK (char_length("dating_profiles"."gender") <= 120 and char_length("dating_profiles"."sexuality") <= 120),
	CONSTRAINT "dating_profiles_intent_check" CHECK ("dating_profiles"."intent" in ('', 'Long-term relationship', 'Long-term, open to short', 'Short-term, open to long', 'Something casual', 'Still figuring it out')),
	CONSTRAINT "dating_profiles_style_check" CHECK ("dating_profiles"."style" in ('', 'Monogamy', 'Non-monogamy', 'Exploring my relationship style')),
	CONSTRAINT "dating_profiles_height_check" CHECK ("dating_profiles"."height_inches" between 24 and 107),
	CONSTRAINT "dating_profiles_clarified_targets_check" CHECK (cardinality("dating_profiles"."clarified_targets") <= 4),
	CONSTRAINT "dating_profiles_search_check" CHECK (("dating_profiles"."age_min" is null and "dating_profiles"."age_max" is null and "dating_profiles"."radius_miles" is null and "dating_profiles"."search_location_id" is null) or ("dating_profiles"."age_min" between 18 and 99 and "dating_profiles"."age_max" between 18 and 99 and "dating_profiles"."age_min" <= "dating_profiles"."age_max" and "dating_profiles"."radius_miles" between 1 and 100))
);
--> statement-breakpoint
CREATE TABLE "event_photo_lookups" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp (3) with time zone,
	"outcome" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_http_status" integer,
	CONSTRAINT "event_photo_lookups_outcome_check" CHECK ("event_photo_lookups"."outcome" in ('pending', 'photo', 'no_photo', 'unavailable', 'failed', 'rate_limited'))
);
--> statement-breakpoint
CREATE TABLE "event_sources" (
	"source" text PRIMARY KEY NOT NULL,
	"cooldown_until" timestamp (3) with time zone,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"category" text,
	"starts_at" timestamp (3) with time zone,
	"ends_at" timestamp (3) with time zone,
	"location_name" text,
	"address" text,
	"city" text,
	"location" "geography_point",
	"image_url" text,
	"status" text DEFAULT 'active' NOT NULL,
	"source" text NOT NULL,
	"external_id" text NOT NULL,
	"source_url" text,
	"last_synced_at" timestamp (3) with time zone,
	"missed_sync_count" integer DEFAULT 0 NOT NULL,
	"details_synced_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_title_check" CHECK ("events"."title" ~ '\S'),
	CONSTRAINT "events_source_check" CHECK ("events"."source" ~ '\S' and "events"."external_id" ~ '\S'),
	CONSTRAINT "events_status_check" CHECK ("events"."status" in ('active', 'inactive', 'offsale', 'cancelled', 'postponed', 'rescheduled')),
	CONSTRAINT "events_end_check" CHECK ("events"."ends_at" >= "events"."starts_at"),
	CONSTRAINT "events_missed_sync_count_check" CHECK ("events"."missed_sync_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ingestion_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"window_starts_at" timestamp (3) with time zone,
	"window_ends_at" timestamp (3) with time zone,
	"started_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	"request_count" integer DEFAULT 0 NOT NULL,
	"fetched_count" integer DEFAULT 0 NOT NULL,
	"accepted_count" integer DEFAULT 0 NOT NULL,
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"upserted_count" integer DEFAULT 0 NOT NULL,
	"reset_count" integer DEFAULT 0 NOT NULL,
	"missed_count" integer DEFAULT 0 NOT NULL,
	"inactivated_count" integer DEFAULT 0 NOT NULL,
	"deleted_count" integer DEFAULT 0 NOT NULL,
	"error_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "ingestion_runs_mode_check" CHECK ("ingestion_runs"."mode" in ('smoke', 'full')),
	CONSTRAINT "ingestion_runs_status_check" CHECK ("ingestion_runs"."status" in ('running', 'completed', 'partial', 'failed')),
	CONSTRAINT "ingestion_runs_finished_check" CHECK ("ingestion_runs"."finished_at" >= "ingestion_runs"."started_at")
);
--> statement-breakpoint
CREATE TABLE "friends_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"age_min" smallint NOT NULL,
	"age_max" smallint NOT NULL,
	"radius_miles" smallint NOT NULL,
	"goals" text[] DEFAULT '{}' NOT NULL,
	"search_location_id" uuid,
	"setup_started" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friends_preferences_revision_check" CHECK ("friends_preferences"."revision" >= 0),
	CONSTRAINT "friends_preferences_age_check" CHECK ("friends_preferences"."age_min" between 18 and 99 and "friends_preferences"."age_max" between 18 and 99 and "friends_preferences"."age_min" <= "friends_preferences"."age_max"),
	CONSTRAINT "friends_preferences_radius_check" CHECK ("friends_preferences"."radius_miles" between 1 and 100),
	CONSTRAINT "friends_preferences_goals_check" CHECK (cardinality("friends_preferences"."goals") <= 20)
);
--> statement-breakpoint
CREATE TABLE "garden_ledger" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"amount" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garden_ledger_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "garden_wallets" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance" integer DEFAULT 300 NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"owned" text[] DEFAULT '{}' NOT NULL,
	"unlocks" text[] DEFAULT '{}' NOT NULL,
	"positions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"costs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"undo" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "garden_wallets_balance_check" CHECK ("garden_wallets"."balance" between 0 and 1000000),
	CONSTRAINT "garden_wallets_revision_check" CHECK ("garden_wallets"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"user_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"request_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_user_id_scope_request_id_pk" PRIMARY KEY("user_id","scope","request_id"),
	CONSTRAINT "idempotency_keys_fingerprint_check" CHECK ("idempotency_keys"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "search_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"origin" text NOT NULL,
	"area_label" text NOT NULL,
	"location" "geography_point" NOT NULL,
	"request_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone,
	CONSTRAINT "search_locations_mode_check" CHECK ("search_locations"."mode" in ('friends', 'dating')),
	CONSTRAINT "search_locations_origin_check" CHECK ("search_locations"."origin" in ('place-search', 'map-pin', 'device-assisted')),
	CONSTRAINT "search_locations_area_label_check" CHECK (char_length("search_locations"."area_label") between 1 and 120 and "search_locations"."area_label" ~ '\S'),
	CONSTRAINT "search_locations_expires_at_check" CHECK ("search_locations"."expires_at" > "search_locations"."created_at")
);
--> statement-breakpoint
CREATE TABLE "photo_galleries" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_galleries_revision_check" CHECK ("photo_galleries"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"object_key" text NOT NULL,
	"content_type" text NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"caption" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photos_object_key_unique" UNIQUE("object_key"),
	CONSTRAINT "photos_position_check" CHECK ("photos"."position" between 1 and 4),
	CONSTRAINT "photos_size_check" CHECK ("photos"."byte_size" > 0 and "photos"."width" > 0 and "photos"."height" > 0),
	CONSTRAINT "photos_caption_check" CHECK (char_length("photos"."caption") between 1 and 40 and "photos"."caption" !~ '^\s|\s$|[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE "profile_customizations" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"interest_order" text[] DEFAULT '{}' NOT NULL,
	"education_audience" text DEFAULT 'both' NOT NULL,
	"occupation_audience" text DEFAULT 'both' NOT NULL,
	"languages_audience" text DEFAULT 'both' NOT NULL,
	"garden_item" text,
	"prompts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"dating_bio" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_customizations_revision_check" CHECK ("profile_customizations"."revision" >= 0),
	CONSTRAINT "profile_customizations_interest_order_check" CHECK (cardinality("profile_customizations"."interest_order") <= 5),
	CONSTRAINT "profile_customizations_education_audience_check" CHECK ("profile_customizations"."education_audience" in ('both', 'friends', 'dating')),
	CONSTRAINT "profile_customizations_occupation_audience_check" CHECK ("profile_customizations"."occupation_audience" in ('both', 'friends', 'dating')),
	CONSTRAINT "profile_customizations_languages_audience_check" CHECK ("profile_customizations"."languages_audience" in ('both', 'friends', 'dating')),
	CONSTRAINT "profile_customizations_prompts_check" CHECK (jsonb_typeof("profile_customizations"."prompts") = 'array'),
	CONSTRAINT "profile_customizations_dating_bio_check" CHECK (char_length("profile_customizations"."dating_bio") between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "profile_details" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"education" text DEFAULT '' NOT NULL,
	"occupation" text DEFAULT '' NOT NULL,
	"languages" text[] DEFAULT '{}' NOT NULL,
	"show_education" boolean DEFAULT false NOT NULL,
	"show_occupation" boolean DEFAULT false NOT NULL,
	"show_languages" boolean DEFAULT false NOT NULL,
	CONSTRAINT "profile_details_revision_check" CHECK ("profile_details"."revision" >= 0),
	CONSTRAINT "profile_details_education_check" CHECK (char_length("profile_details"."education") <= 120),
	CONSTRAINT "profile_details_occupation_check" CHECK (char_length("profile_details"."occupation") <= 120),
	CONSTRAINT "profile_details_languages_check" CHECK (cardinality("profile_details"."languages") <= 12)
);
--> statement-breakpoint
CREATE TABLE "profile_interests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "profile_interests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_interests_label_check" CHECK (char_length("profile_interests"."label") between 1 and 120 and "profile_interests"."label" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"bio" text,
	"birthdate" date,
	"city" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_username_check" CHECK (char_length("profiles"."username") between 1 and 80 and "profiles"."username" !~ '^\s|\s$'),
	CONSTRAINT "profiles_display_name_check" CHECK (char_length("profiles"."display_name") between 1 and 120 and "profiles"."display_name" !~ '^\s|\s$'),
	CONSTRAINT "profiles_bio_check" CHECK (char_length("profiles"."bio") <= 1000),
	CONSTRAINT "profiles_city_check" CHECK (char_length("profiles"."city") between 1 and 120 and "profiles"."city" !~ '^\s|\s$')
);
--> statement-breakpoint
CREATE TABLE "push_devices" (
	"token" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"platform" text DEFAULT 'android' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_devices_token_check" CHECK (char_length("push_devices"."token") between 20 and 4096),
	CONSTRAINT "push_devices_platform_check" CHECK ("push_devices"."platform" in ('android', 'ios'))
);
--> statement-breakpoint
CREATE TABLE "push_outbox" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "push_outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref" text DEFAULT '' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claimed_until" timestamp (3) with time zone,
	"sent_at" timestamp (3) with time zone,
	CONSTRAINT "push_outbox_kind_check" CHECK ("push_outbox"."kind" in ('message', 'connection_request', 'connection_accepted'))
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reporter_id" uuid,
	"request_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"context" text NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_reason_check" CHECK ("reports"."reason" in ('Harassment', 'Inappropriate content', 'Impersonation', 'Safety concern', 'Other')),
	CONSTRAINT "reports_context_check" CHECK (char_length("reports"."context") <= 1000),
	CONSTRAINT "reports_not_self_check" CHECK ("reports"."reporter_id" <> "reports"."target_id")
);
--> statement-breakpoint
CREATE TABLE "availability_windows" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "availability_windows_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" uuid NOT NULL,
	"day_of_week" smallint NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_windows_day_check" CHECK ("availability_windows"."day_of_week" between 0 and 6),
	CONSTRAINT "availability_windows_order_check" CHECK ("availability_windows"."start_time" < "availability_windows"."end_time")
);
--> statement-breakpoint
CREATE TABLE "schedule_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"time_zone" text,
	"show_availability" boolean DEFAULT false NOT NULL,
	CONSTRAINT "schedule_settings_revision_check" CHECK ("schedule_settings"."revision" >= 0),
	CONSTRAINT "schedule_settings_time_zone_check" CHECK (char_length("schedule_settings"."time_zone") between 1 and 100)
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"notifications" boolean DEFAULT true NOT NULL,
	"availability" boolean DEFAULT true NOT NULL,
	"discoverable" boolean DEFAULT true NOT NULL,
	"location" boolean DEFAULT false NOT NULL,
	"messages" boolean DEFAULT false NOT NULL,
	"plans" boolean DEFAULT false NOT NULL,
	"matches" boolean DEFAULT false NOT NULL,
	"friends_discovery" boolean DEFAULT true NOT NULL,
	"dating_discovery" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_revision_check" CHECK ("settings"."revision" >= 0)
);
--> statement-breakpoint
CREATE TABLE "usage_days" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	"profile_opens" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_days_user_id_day_pk" PRIMARY KEY("user_id","day"),
	CONSTRAINT "usage_days_seconds_check" CHECK ("usage_days"."seconds" between 0 and 86400),
	CONSTRAINT "usage_days_profile_opens_check" CHECK ("usage_days"."profile_opens" >= 0)
);
--> statement-breakpoint
CREATE TABLE "usage_presence" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_beat" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_user_a_users_id_fk" FOREIGN KEY ("user_a") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_user_b_users_id_fk" FOREIGN KEY ("user_b") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_initiated_by_users_id_fk" FOREIGN KEY ("initiated_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sent_connection_requests" ADD CONSTRAINT "sent_connection_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_a_users_id_fk" FOREIGN KEY ("user_a") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_b_users_id_fk" FOREIGN KEY ("user_b") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_fk" FOREIGN KEY ("conversation_id","sender_id") REFERENCES "public"."conversation_participants"("conversation_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dating_profiles" ADD CONSTRAINT "dating_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dating_profiles" ADD CONSTRAINT "dating_profiles_search_location_id_search_locations_id_fk" FOREIGN KEY ("search_location_id") REFERENCES "public"."search_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_photo_lookups" ADD CONSTRAINT "event_photo_lookups_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friends_preferences" ADD CONSTRAINT "friends_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friends_preferences" ADD CONSTRAINT "friends_preferences_search_location_id_search_locations_id_fk" FOREIGN KEY ("search_location_id") REFERENCES "public"."search_locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garden_ledger" ADD CONSTRAINT "garden_ledger_user_id_garden_wallets_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."garden_wallets"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "garden_wallets" ADD CONSTRAINT "garden_wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_locations" ADD CONSTRAINT "search_locations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_galleries" ADD CONSTRAINT "photo_galleries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_customizations" ADD CONSTRAINT "profile_customizations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_details" ADD CONSTRAINT "profile_details_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_interests" ADD CONSTRAINT "profile_interests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_devices" ADD CONSTRAINT "push_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_outbox" ADD CONSTRAINT "push_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_windows" ADD CONSTRAINT "availability_windows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_settings" ADD CONSTRAINT "schedule_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settings" ADD CONSTRAINT "settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_days" ADD CONSTRAINT "usage_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_presence" ADD CONSTRAINT "usage_presence_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blocks_blocked_id_index" ON "blocks" USING btree ("blocked_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connections_pair_index" ON "connections" USING btree ("user_a","user_b");--> statement-breakpoint
CREATE INDEX "connections_user_b_index" ON "connections" USING btree ("user_b");--> statement-breakpoint
CREATE INDEX "sent_connection_requests_user_created_index" ON "sent_connection_requests" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "conversation_participants_user_index" ON "conversation_participants" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversations_pair_index" ON "conversations" USING btree ("user_a","user_b");--> statement-breakpoint
CREATE INDEX "conversations_user_b_index" ON "conversations" USING btree ("user_b");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_conversation_seq_index" ON "messages" USING btree ("conversation_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "messages_sender_request_index" ON "messages" USING btree ("sender_id","client_request_id");--> statement-breakpoint
CREATE INDEX "event_photo_lookups_next_attempt_index" ON "event_photo_lookups" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "events_source_external_id_index" ON "events" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "events_status_starts_at_index" ON "events" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "events_location_index" ON "events" USING gist ("location");--> statement-breakpoint
CREATE INDEX "ingestion_runs_source_started_index" ON "ingestion_runs" USING btree ("source","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_at_index" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "search_locations_user_request_index" ON "search_locations" USING btree ("user_id","request_id");--> statement-breakpoint
CREATE INDEX "search_locations_location_index" ON "search_locations" USING gist ("location");--> statement-breakpoint
CREATE INDEX "search_locations_expires_at_index" ON "search_locations" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "photos_user_position_index" ON "photos" USING btree ("user_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "profile_interests_user_label_index" ON "profile_interests" USING btree ("user_id","label");--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_username_lower_index" ON "profiles" USING btree (lower("username"));--> statement-breakpoint
CREATE INDEX "push_devices_user_index" ON "push_devices" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_outbox_pending_index" ON "push_outbox" USING btree ("user_id","kind","ref") WHERE "push_outbox"."sent_at" is null;--> statement-breakpoint
CREATE INDEX "push_outbox_unsent_index" ON "push_outbox" USING btree ("id") WHERE "push_outbox"."sent_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_reporter_request_index" ON "reports" USING btree ("reporter_id","request_id");--> statement-breakpoint
CREATE INDEX "reports_reporter_received_index" ON "reports" USING btree ("reporter_id","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "availability_windows_user_start_index" ON "availability_windows" USING btree ("user_id","day_of_week","start_time");--> statement-breakpoint
CREATE INDEX "usage_days_day_index" ON "usage_days" USING btree ("day");