-- Existing business_partners start ACTIVE/0 by absence of events; no invented history.
CREATE TABLE partner_status_events (
 tenant_id uuid NOT NULL, partner_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 request_id uuid NOT NULL, before_status text NOT NULL CHECK(before_status IN ('ACTIVE','INACTIVE')),
 status text NOT NULL CHECK(status IN ('ACTIVE','INACTIVE') AND status<>before_status),
 reason text CHECK(reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND btrim(reason)<>'' AND reason !~ '[[:cntrl:]]')),
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'INACTIVE' OR reason IS NOT NULL),
 PRIMARY KEY(tenant_id,partner_id,version), UNIQUE(tenant_id,partner_id,request_id),
 FOREIGN KEY(tenant_id,partner_id) REFERENCES business_partners(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE partner_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_status_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON partner_status_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON partner_status_events TO suite_runtime;
CREATE FUNCTION validate_partner_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE predecessor partner_status_events%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 SELECT * INTO predecessor FROM partner_status_events WHERE tenant_id=NEW.tenant_id AND partner_id=NEW.partner_id ORDER BY version DESC LIMIT 1;
 IF NEW.version<>coalesce(predecessor.version,0)+1 OR NEW.before_status<>coalesce(predecessor.status,'ACTIVE')
 OR NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE r.tenant_id=NEW.tenant_id AND r.version=NEW.configuration_version AND r.modules @> '[{"id":"business_partners","version":"1.0.0"}]'::jsonb)
 THEN RAISE EXCEPTION 'Invalid partner status predecessor or release' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER partner_status_validate BEFORE INSERT ON partner_status_events FOR EACH ROW EXECUTE FUNCTION validate_partner_status();
