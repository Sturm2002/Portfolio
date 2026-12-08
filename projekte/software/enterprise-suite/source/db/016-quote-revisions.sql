ALTER TABLE sales_quotes ADD COLUMN row_version integer NOT NULL DEFAULT 1 CHECK(row_version>0);
CREATE TABLE quote_revisions (
 tenant_id uuid NOT NULL, quote_id uuid NOT NULL, version integer NOT NULL CHECK(version>1),
 snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object' AND jsonb_typeof(snapshot->'lines')='array' AND jsonb_array_length(snapshot->'lines') BETWEEN 1 AND 50 AND snapshot ?& ARRAY['total_net','issuer_snapshot','customer_snapshot','currency','calculation_version']),
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL CHECK(configuration_version>0), created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,quote_id,version), FOREIGN KEY(tenant_id,quote_id) REFERENCES sales_quotes(tenant_id,id), FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE quote_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON quote_revisions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON quote_revisions TO suite_runtime;
GRANT UPDATE(row_version) ON sales_quotes TO suite_runtime;
CREATE FUNCTION validate_quote_revision() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM sales_quotes WHERE tenant_id=NEW.tenant_id AND id=NEW.quote_id AND row_version=NEW.version-1) THEN RAISE EXCEPTION 'Invalid revision sequence' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"core","version":"1.0.0"},{"id":"legal_entities","version":"1.0.0"},{"id":"business_partners","version":"1.0.0"},{"id":"products","version":"1.0.0"},{"id":"sales_quotes","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid revision release' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER quote_revision_sequence BEFORE INSERT ON quote_revisions FOR EACH ROW EXECUTE FUNCTION validate_quote_revision();
CREATE FUNCTION validate_quote_pointer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.row_version<>OLD.row_version+1 OR NOT EXISTS(SELECT FROM quote_revisions WHERE tenant_id=NEW.tenant_id AND quote_id=NEW.id AND version=NEW.row_version) THEN RAISE EXCEPTION 'Missing revision' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER quote_pointer BEFORE UPDATE OF row_version ON sales_quotes FOR EACH ROW EXECUTE FUNCTION validate_quote_pointer();
