-- Shared tenant advisory lock is an API transaction prerequisite; direct SQL is trusted.
CREATE FUNCTION guard_approved_performance_reversal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.command='REVERSE' AND (SELECT after_state FROM service_approval_events WHERE tenant_id=NEW.tenant_id AND record_id=NEW.reverses_event_id ORDER BY after_version DESC LIMIT 1)='APPROVED' THEN RAISE EXCEPTION 'Revoke approval before reversal' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER approval_reversal_guard BEFORE INSERT ON service_performance_events FOR EACH ROW EXECUTE FUNCTION guard_approved_performance_reversal();
