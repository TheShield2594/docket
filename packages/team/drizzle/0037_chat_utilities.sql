CREATE TABLE "team_message_pins" (
	"message_id" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"pinned_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_message_reminders" (
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"remind_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_message_reminders_user_id_message_id_pk" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "team_saved_messages" (
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_saved_messages_user_id_message_id_pk" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
CREATE TABLE "team_scheduled_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"parent_id" text,
	"author_id" text NOT NULL,
	"body" text NOT NULL,
	"send_at" timestamp (3) with time zone NOT NULL,
	"problem" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_thread_follows" (
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"following" boolean NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_thread_follows_user_id_message_id_pk" PRIMARY KEY("user_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "team_message_pins" ADD CONSTRAINT "team_message_pins_message_id_team_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_message_pins" ADD CONSTRAINT "team_message_pins_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_message_reminders" ADD CONSTRAINT "team_message_reminders_message_id_team_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_saved_messages" ADD CONSTRAINT "team_saved_messages_message_id_team_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_scheduled_messages" ADD CONSTRAINT "team_scheduled_messages_channel_id_team_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."team_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_scheduled_messages" ADD CONSTRAINT "team_scheduled_messages_parent_id_team_messages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_thread_follows" ADD CONSTRAINT "team_thread_follows_message_id_team_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."team_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_message_pins_channel_idx" ON "team_message_pins" USING btree ("channel_id","created_at");--> statement-breakpoint
CREATE INDEX "team_message_reminders_due_idx" ON "team_message_reminders" USING btree ("remind_at");--> statement-breakpoint
CREATE INDEX "team_saved_messages_list_idx" ON "team_saved_messages" USING btree ("workspace_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "team_scheduled_messages_author_idx" ON "team_scheduled_messages" USING btree ("workspace_id","author_id","send_at");--> statement-breakpoint
CREATE INDEX "team_scheduled_messages_due_idx" ON "team_scheduled_messages" USING btree ("send_at") WHERE "team_scheduled_messages"."problem" IS NULL;--> statement-breakpoint
CREATE INDEX "team_thread_follows_message_idx" ON "team_thread_follows" USING btree ("message_id");