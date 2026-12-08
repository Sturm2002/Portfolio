-- DRAFT is the absence of an internal release event, never inferred history.
ALTER TABLE sales_quotes DROP COLUMN status;
ALTER TABLE sales_quotes ADD UNIQUE(tenant_id,id,row_version);
CREATE TABLE quote_releases (
 tenant_id uuid NOT NULL, quote_id uuid NOT NULL, id uuid NOT NULL,
 content_version integer NOT NULL CHECK(content_version>0), snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,quote_id), UNIQUE(tenant_id,id), UNIQUE(tenant_id,quote_id,id,content_version),
 FOREIGN KEY(tenant_id,quote_id,content_version) REFERENCES sales_quotes(tenant_id,id,row_version),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE quote_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON quote_releases USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON quote_releases TO suite_runtime;
CREATE FUNCTION validate_quote_release() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT FROM configuration_releases WHERE tenant_id=NEW.tenant_id AND version=NEW.configuration_version AND modules @> '[{"id":"sales_quotes","version":"1.0.0"}]'::jsonb) THEN RAISE EXCEPTION 'Invalid release configuration' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER quote_release_configuration BEFORE INSERT ON quote_releases FOR EACH ROW EXECUTE FUNCTION validate_quote_release();
CREATE OR REPLACE FUNCTION validate_quote_pointer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT FROM quote_releases WHERE tenant_id=NEW.tenant_id AND quote_id=NEW.id) OR NEW.row_version<>OLD.row_version+1 OR NOT EXISTS(SELECT FROM quote_revisions WHERE tenant_id=NEW.tenant_id AND quote_id=NEW.id AND version=NEW.row_version) THEN RAISE EXCEPTION 'Missing revision or released quote' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION freeze_released_quote() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS(SELECT FROM quote_releases WHERE tenant_id=NEW.tenant_id AND quote_id=NEW.quote_id) THEN RAISE EXCEPTION 'Quote is released' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER released_quote_revision BEFORE INSERT ON quote_revisions FOR EACH ROW EXECUTE FUNCTION freeze_released_quote();
