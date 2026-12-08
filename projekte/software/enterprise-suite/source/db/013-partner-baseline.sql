CREATE FUNCTION guard_partner_baseline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.row_version<>1 THEN RAISE EXCEPTION 'Initial partner version must be one' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER partner_baseline BEFORE INSERT ON business_partners FOR EACH ROW EXECUTE FUNCTION guard_partner_baseline();
