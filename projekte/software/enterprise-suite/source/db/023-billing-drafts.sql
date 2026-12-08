-- Internal estimates only. No invoices, taxes, receivables or historical backfill.
CREATE TABLE billing_drafts (
 tenant_id uuid NOT NULL, id uuid NOT NULL, draft_number text NOT NULL CHECK(draft_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
 order_id uuid NOT NULL, request_id uuid NOT NULL, payload jsonb NOT NULL,
 currency text NOT NULL CHECK(currency IN ('EUR','USD')), total_net numeric NOT NULL CHECK(total_net>=0 AND scale(total_net)<=2 AND total_net<100000000000000000000),
 issuer_snapshot jsonb NOT NULL, customer_snapshot jsonb NOT NULL,
 calculation_version text NOT NULL CHECK(calculation_version='record-group-half-up-v1'), actor text NOT NULL,
 configuration_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,draft_number), UNIQUE(tenant_id,request_id), UNIQUE(tenant_id,id,order_id), UNIQUE(tenant_id,id,configuration_version),
 FOREIGN KEY(tenant_id,order_id) REFERENCES sales_orders(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE TABLE billing_draft_lines (
 tenant_id uuid NOT NULL, draft_id uuid NOT NULL, order_id uuid NOT NULL, line_position integer NOT NULL,
 product_snapshot jsonb NOT NULL, quantity numeric NOT NULL CHECK(quantity>0 AND quantity<1000000000 AND scale(quantity)<=6),
 unit_price numeric NOT NULL CHECK(unit_price>=0 AND unit_price<1000000000 AND scale(unit_price)<=4),
 line_total numeric NOT NULL CHECK(line_total>=0 AND scale(line_total)<=2),
 PRIMARY KEY(tenant_id,draft_id,line_position),
 FOREIGN KEY(tenant_id,draft_id,order_id) REFERENCES billing_drafts(tenant_id,id,order_id),
 FOREIGN KEY(tenant_id,order_id,line_position) REFERENCES sales_order_lines(tenant_id,order_id,position)
);
CREATE TABLE billing_draft_bindings (
 tenant_id uuid NOT NULL, draft_id uuid NOT NULL, line_position integer NOT NULL, record_id uuid NOT NULL,
 approval_event_id uuid NOT NULL, approval_version integer NOT NULL CHECK(approval_version>0),
 record_snapshot jsonb NOT NULL, approval_snapshot jsonb NOT NULL,
 PRIMARY KEY(tenant_id,draft_id,record_id),
 FOREIGN KEY(tenant_id,draft_id,line_position) REFERENCES billing_draft_lines(tenant_id,draft_id,line_position),
 FOREIGN KEY(tenant_id,record_id) REFERENCES service_performance_events(tenant_id,id),
 FOREIGN KEY(tenant_id,approval_event_id) REFERENCES service_approval_events(tenant_id,id)
);
CREATE TABLE billing_draft_audit (
 tenant_id uuid NOT NULL, draft_id uuid NOT NULL, actor text NOT NULL, configuration_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,draft_id),
 FOREIGN KEY(tenant_id,draft_id,configuration_version) REFERENCES billing_drafts(tenant_id,id,configuration_version)
);
CREATE TABLE billing_draft_voids (
 tenant_id uuid NOT NULL, draft_id uuid NOT NULL, id uuid NOT NULL, request_id uuid NOT NULL,
 actor text NOT NULL, reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 500 AND reason !~ '[[:cntrl:]]'),
 configuration_version integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,draft_id), UNIQUE(tenant_id,id), UNIQUE(tenant_id,request_id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES billing_drafts(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
CREATE TABLE billing_record_claims (
 tenant_id uuid NOT NULL, record_id uuid NOT NULL, draft_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,record_id),
 FOREIGN KEY(tenant_id,draft_id,record_id) REFERENCES billing_draft_bindings(tenant_id,draft_id,record_id)
);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['billing_drafts','billing_draft_lines','billing_draft_bindings','billing_draft_audit','billing_draft_voids','billing_record_claims'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON %I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
 EXECUTE format('GRANT SELECT,INSERT ON %I TO suite_runtime',t);
 END LOOP;
END $$;
GRANT DELETE ON billing_record_claims TO suite_runtime;
CREATE FUNCTION validate_billing_configuration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"billing_drafts","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid billing configuration' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_configuration BEFORE INSERT ON billing_drafts FOR EACH ROW EXECUTE FUNCTION validate_billing_configuration();
CREATE TRIGGER billing_void_configuration BEFORE INSERT ON billing_draft_voids FOR EACH ROW EXECUTE FUNCTION validate_billing_configuration();
CREATE FUNCTION validate_billing_binding() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original service_performance_events; approval service_approval_events; source_order uuid;
BEGIN
 SELECT order_id INTO source_order FROM billing_drafts WHERE tenant_id=NEW.tenant_id AND id=NEW.draft_id;
 SELECT * INTO original FROM service_performance_events WHERE tenant_id=NEW.tenant_id AND id=NEW.record_id AND order_id=source_order AND line_position=NEW.line_position AND command='RECORD';
 IF NOT FOUND OR EXISTS(SELECT FROM service_performance_events WHERE tenant_id=NEW.tenant_id AND reverses_event_id=NEW.record_id) THEN RAISE EXCEPTION 'Invalid billing record' USING ERRCODE='23514'; END IF;
 SELECT * INTO approval FROM service_approval_events WHERE tenant_id=NEW.tenant_id AND record_id=NEW.record_id ORDER BY after_version DESC LIMIT 1;
 IF approval.id IS DISTINCT FROM NEW.approval_event_id OR approval.after_version IS DISTINCT FROM NEW.approval_version OR approval.after_state IS DISTINCT FROM 'APPROVED' THEN RAISE EXCEPTION 'Invalid billing approval' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_binding BEFORE INSERT ON billing_draft_bindings FOR EACH ROW EXECUTE FUNCTION validate_billing_binding();
CREATE FUNCTION guard_billing_claim() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN
 IF NOT EXISTS(SELECT FROM billing_draft_voids WHERE tenant_id=OLD.tenant_id AND draft_id=OLD.draft_id) THEN RAISE EXCEPTION 'Void required to release claim' USING ERRCODE='23514'; END IF;
 RETURN OLD;
 END IF;
 IF EXISTS(SELECT FROM billing_draft_voids WHERE tenant_id=NEW.tenant_id AND draft_id=NEW.draft_id) THEN RAISE EXCEPTION 'Voided draft cannot claim' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_claim BEFORE INSERT OR DELETE ON billing_record_claims FOR EACH ROW EXECUTE FUNCTION guard_billing_claim();
CREATE FUNCTION guard_billing_source() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF (TG_TABLE_NAME='service_approval_events' AND NEW.command='REVOKE') THEN
 IF EXISTS(SELECT FROM billing_record_claims WHERE tenant_id=NEW.tenant_id AND record_id=NEW.record_id) THEN RAISE EXCEPTION 'Active billing claim' USING ERRCODE='23514'; END IF;
 ELSIF TG_TABLE_NAME='service_performance_events' AND NEW.command='REVERSE' THEN
 IF EXISTS(SELECT FROM billing_record_claims WHERE tenant_id=NEW.tenant_id AND record_id=NEW.reverses_event_id) THEN RAISE EXCEPTION 'Active billing claim' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER billing_approval_guard BEFORE INSERT ON service_approval_events FOR EACH ROW EXECUTE FUNCTION guard_billing_source();
CREATE TRIGGER billing_reversal_guard BEFORE INSERT ON service_performance_events FOR EACH ROW EXECUTE FUNCTION guard_billing_source();
