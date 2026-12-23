-- Trusted since PostgreSQL 13: the database's owner can add it, without being a superuser.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "team_contacts_name_search" ON "team_contacts" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_contacts_email_search" ON "team_contacts" USING gin ("email" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_contacts_company_search" ON "team_contacts" USING gin ("company" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_events_title_search" ON "team_events" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_files_name_search" ON "team_files" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_mail_messages_recent_idx" ON "team_mail_messages" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "team_mail_messages_text_search" ON "team_mail_messages" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_mail_messages_sender_search" ON "team_mail_messages" USING gin ((coalesce("sender" ->> 'name', '') || ' ' || coalesce("sender" ->> 'address', '')) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_mail_threads_recent_idx" ON "team_mail_threads" USING btree ("workspace_id","last_at");--> statement-breakpoint
CREATE INDEX "team_mail_threads_search" ON "team_mail_threads" USING gin ("subject" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_messages_recent_idx" ON "team_messages" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "team_messages_search" ON "team_messages" USING gin ("body" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_notes_title_search" ON "team_notes" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_notes_text_search" ON "team_notes" USING gin ("text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_rows_search" ON "team_rows" USING gin ("search" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_tasks_title_search" ON "team_tasks" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "team_tasks_body_search" ON "team_tasks" USING gin ("body" gin_trgm_ops);