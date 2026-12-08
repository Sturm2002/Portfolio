CREATE TABLE purchase_service_events (
 tenant_id uuid NOT NULL, purchase_id uuid NOT NULL, id uuid NOT NULL, request_id uuid NOT NULL,
 line_position integer NOT NULL, command text NOT NULL CHECK(command IN ('RECORD','REVERSE')),
 quantity numeric NOT NULL CHECK(quantity>0 AND quantity<1000000000 AND scale(quantity)<=6), unit text NOT NULL,
 reverses_event_id uuid, actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 note text CHECK(note IS NULL OR (length(note)<=500 AND note !~ '[[:cntrl:]]')),
 reason text CHECK(reason IS NULL OR (length(reason) BETWEEN 1 AND 500 AND length(btrim(reason))>0 AND reason !~ '[[:cntrl:]]')),
 payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,purchase_id,id),UNIQUE(tenant_id,purchase_id,request_id),UNIQUE(tenant_id,reverses_event_id),
 FOREIGN KEY(tenant_id,purchase_id,line_position) REFERENCES purchase_order_lines(tenant_id,purchase_id,position),
 FOREIGN KEY(tenant_id,purchase_id,reverses_event_id) REFERENCES purchase_service_events(tenant_id,purchase_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version),
 CHECK((command='RECORD' AND reverses_event_id IS NULL AND reason IS NULL) OR (command='REVERSE' AND reverses_event_id IS NOT NULL AND reason IS NOT NULL AND note IS NULL))
);
ALTER TABLE purchase_service_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_service_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON purchase_service_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON purchase_service_events TO suite_runtime;
CREATE FUNCTION validate_purchase_service() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE l record; original record; received numeric; BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"purchase_services","version":"1.0.0"},{"id":"purchasing_orders","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid service release' USING ERRCODE='23514'; END IF;
 IF coalesce((SELECT new_status FROM purchase_status_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id ORDER BY next_version DESC LIMIT 1),'DRAFT')<>'CONFIRMED' THEN RAISE EXCEPTION 'Confirmed purchase required' USING ERRCODE='23514'; END IF;
 SELECT * INTO l FROM purchase_order_lines WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id AND position=NEW.line_position;
 IF NOT FOUND OR l.product_snapshot->>'kind'<>'service' OR NEW.unit IS DISTINCT FROM l.product_snapshot->>'base_unit' THEN RAISE EXCEPTION 'Service snapshot unit required' USING ERRCODE='23514'; END IF;
 IF NEW.command='REVERSE' THEN
 SELECT * INTO original FROM purchase_service_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id AND id=NEW.reverses_event_id;
 IF NOT FOUND OR original.command<>'RECORD' OR original.line_position<>NEW.line_position OR original.quantity<>NEW.quantity OR original.unit<>NEW.unit THEN RAISE EXCEPTION 'Invalid full reversal' USING ERRCODE='23514'; END IF;
 ELSE
 SELECT coalesce(sum(CASE WHEN command='RECORD' THEN quantity ELSE -quantity END),0) INTO received FROM purchase_service_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id AND line_position=NEW.line_position;
 IF received+NEW.quantity>l.quantity THEN RAISE EXCEPTION 'Over service' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_service BEFORE INSERT ON purchase_service_events FOR EACH ROW EXECUTE FUNCTION validate_purchase_service();
CREATE FUNCTION guard_purchase_services_cancel() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 IF NEW.new_status='CANCELLED' AND EXISTS(SELECT FROM purchase_service_events WHERE tenant_id=NEW.tenant_id AND purchase_id=NEW.purchase_id GROUP BY line_position HAVING sum(CASE WHEN command='RECORD' THEN quantity ELSE -quantity END)>0) THEN RAISE EXCEPTION 'Reverse services before cancellation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER purchase_services_cancel BEFORE INSERT ON purchase_status_events FOR EACH ROW EXECUTE FUNCTION guard_purchase_services_cancel();
