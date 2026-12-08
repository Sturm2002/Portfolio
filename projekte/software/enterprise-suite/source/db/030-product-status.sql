-- Existing products start ACTIVE/0 by absence of events; no invented history.
CREATE TABLE product_status_events (
 tenant_id uuid NOT NULL, product_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
 request_id uuid NOT NULL, before_status text NOT NULL CHECK(before_status IN ('ACTIVE','INACTIVE')),
 status text NOT NULL CHECK(status IN ('ACTIVE','INACTIVE') AND status<>before_status),
 reason text CHECK(reason IS NULL OR (char_length(reason) BETWEEN 1 AND 500 AND btrim(reason)<>'' AND reason !~ '[[:cntrl:]]')),
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(status<>'INACTIVE' OR reason IS NOT NULL),
 PRIMARY KEY(tenant_id,product_id,version), UNIQUE(tenant_id,product_id,request_id),
 FOREIGN KEY(tenant_id,product_id) REFERENCES products(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE product_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_status_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_status_events USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON product_status_events TO suite_runtime;
CREATE FUNCTION validate_product_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE predecessor product_status_events%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text,7312402));
 SELECT * INTO predecessor FROM product_status_events WHERE tenant_id=NEW.tenant_id AND product_id=NEW.product_id ORDER BY version DESC LIMIT 1;
 IF NEW.version<>coalesce(predecessor.version,0)+1 OR NEW.before_status<>coalesce(predecessor.status,'ACTIVE')
 OR NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE r.tenant_id=NEW.tenant_id AND r.version=NEW.configuration_version AND r.modules @> '[{"id":"products","version":"1.0.0"}]'::jsonb)
 THEN RAISE EXCEPTION 'Invalid product status predecessor or release' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER product_status_validate BEFORE INSERT ON product_status_events FOR EACH ROW EXECUTE FUNCTION validate_product_status();
