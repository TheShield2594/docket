-- Published form versions and the activity log are write-once. Rows can be
-- inserted, and removed by deletes that cascade from their form or response
-- (retention), but never changed in place.
CREATE FUNCTION docket_refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are write-once', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER docket_form_versions_write_once BEFORE UPDATE ON "docket_form_versions"
  FOR EACH ROW EXECUTE FUNCTION docket_refuse_update();
--> statement-breakpoint
CREATE TRIGGER docket_response_activity_write_once BEFORE UPDATE ON "docket_response_activity"
  FOR EACH ROW EXECUTE FUNCTION docket_refuse_update();
