-- Version 1 is a baseline, not invented historical actor/time/snapshot.
ALTER TABLE products ADD COLUMN row_version integer NOT NULL DEFAULT 1 CHECK(row_version>0);
CREATE TABLE product_revisions (
 tenant_id uuid NOT NULL, resource_id uuid NOT NULL, version integer NOT NULL CHECK(version>1),
 before_name text NOT NULL, after_name text NOT NULL,
 actor text NOT NULL CHECK(length(actor)>0), configuration_version integer NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,resource_id,version),
 FOREIGN KEY(tenant_id,resource_id) REFERENCES products(tenant_id,id),
 FOREIGN KEY(tenant_id,configuration_version) REFERENCES configuration_releases(tenant_id,version)
);
ALTER TABLE product_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_revisions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON product_revisions TO suite_runtime;
GRANT UPDATE(name,row_version) ON products TO suite_runtime;
CREATE FUNCTION validate_product_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM products p WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.resource_id AND p.row_version=NEW.version-1 AND p.name=NEW.before_name)
 OR NOT EXISTS(SELECT FROM configuration_releases r JOIN configuration_heads h USING(tenant_id,version) WHERE r.tenant_id=NEW.tenant_id AND r.version=NEW.configuration_version AND r.modules @> '[{"id":"products","version":"1.0.0"}]'::jsonb)
 OR char_length(NEW.after_name) NOT BETWEEN 1 AND 200 OR btrim(NEW.after_name)='' OR NEW.after_name ~ '[[:cntrl:]]'
 OR (NEW.before_name=NEW.after_name)
 THEN RAISE EXCEPTION 'Invalid product revision' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER product_revision_validate BEFORE INSERT ON product_revisions FOR EACH ROW EXECUTE FUNCTION validate_product_revision();
CREATE FUNCTION guard_product_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.tenant_id,NEW.id,NEW.product_number,NEW.kind,NEW.base_unit,NEW.configuration_version) IS DISTINCT FROM (OLD.tenant_id,OLD.id,OLD.product_number,OLD.kind,OLD.base_unit,OLD.configuration_version)
 OR NEW.row_version<>OLD.row_version+1
 OR NOT EXISTS(SELECT FROM product_revisions r WHERE r.tenant_id=OLD.tenant_id AND r.resource_id=OLD.id AND r.version=NEW.row_version AND r.before_name=OLD.name AND r.after_name=NEW.name)
 THEN RAISE EXCEPTION 'Matching immutable revision required' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER product_update_guard BEFORE UPDATE ON products FOR EACH ROW EXECUTE FUNCTION guard_product_update();
-- API transaction/tenant lock is the command boundary; direct trusted SQL may insert
-- an orphan revision without updating the row, but cannot update without a match.
CREATE FUNCTION product_baseline() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.row_version<>1 THEN RAISE EXCEPTION 'Product baseline must be one' USING ERRCODE='23514'; END IF; RETURN NEW; END $$;
CREATE TRIGGER product_baseline BEFORE INSERT ON products FOR EACH ROW EXECUTE FUNCTION product_baseline();

ALTER TABLE products DROP CONSTRAINT products_name_check;
ALTER TABLE products ADD CONSTRAINT products_name_check CHECK(char_length(name) BETWEEN 1 AND 200 AND btrim(name)<>'' AND name !~ '[[:cntrl:]]');
