-- 014: documents (spec Part 19). A document is a titled record with a category, tags and an optional parcel or
-- tree; its files are versions. Versions are append-only, so the upload history can never be rewritten.
-- Files themselves live in file storage (never in the database), under random keys.

INSERT INTO permissions (key, description) VALUES
  ('document:sensitive', 'See and upload ownership, cadastral and invoice documents'),
  ('advice:write', 'Write and edit agronomist advice');

INSERT INTO role_permissions (role_id, permission_key)
SELECT r.id, v.permission_key
FROM (VALUES
  ('owner', 'document:sensitive'),
  ('owner', 'advice:write'),
  ('farm_manager', 'document:sensitive'),
  ('farm_manager', 'advice:write'),
  ('farmer', 'document:sensitive'),
  ('agronomist', 'advice:write')
) AS v(role_key, permission_key)
JOIN roles r ON r.key = v.role_key AND r.org_id IS NULL;

CREATE TABLE documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  category        text NOT NULL CHECK (category IN ('ownership', 'cadastral', 'invoice', 'soil_analysis', 'certification', 'report', 'map', 'other')),
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description     text CHECK (char_length(description) <= 1000),
  tags            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10),
  parcel_id       uuid REFERENCES parcels(id),
  plant_id        uuid REFERENCES plants(id),
  current_version integer NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  removed_by      uuid REFERENCES users(id),
  removed_at      timestamptz,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'removed') = (removed_at IS NOT NULL)),
  -- A tree's document also belongs to the tree's parcel.
  CHECK (plant_id IS NULL OR parcel_id IS NOT NULL)
);
CREATE INDEX documents_org_idx ON documents (org_id, updated_at DESC) WHERE status = 'active';
CREATE INDEX documents_parcel_idx ON documents (parcel_id, category) WHERE status = 'active';
CREATE INDEX documents_plant_idx ON documents (plant_id) WHERE status = 'active' AND plant_id IS NOT NULL;
CREATE INDEX documents_tags_idx ON documents USING gin (tags);
CREATE TRIGGER documents_updated_at BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  document_id  uuid NOT NULL REFERENCES documents(id),
  version      integer NOT NULL CHECK (version >= 1),
  file_name    text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes   bigint NOT NULL CHECK (size_bytes > 0),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key  text NOT NULL UNIQUE,
  note         text CHECK (char_length(note) <= 500),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);
CREATE INDEX document_versions_org_idx ON document_versions (org_id, document_id);

-- Everything a document points at must belong to the same organization.
CREATE OR REPLACE FUNCTION documents_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.parcel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM parcels p WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  IF NEW.plant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM plants t WHERE t.id = NEW.plant_id AND t.org_id = NEW.org_id AND t.parcel_id = NEW.parcel_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER documents_same_org BEFORE INSERT OR UPDATE OF org_id, parcel_id, plant_id ON documents
  FOR EACH ROW EXECUTE FUNCTION documents_same_org();

CREATE OR REPLACE FUNCTION document_versions_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'document versions are append-only' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = NEW.document_id AND d.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON document_versions
  FOR EACH ROW EXECUTE FUNCTION document_versions_guard();

-- No DELETE: removing hides a document, the record and files stay.
GRANT SELECT, INSERT, UPDATE ON documents TO agroos_app;
GRANT SELECT, INSERT ON document_versions TO agroos_app;
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY documents_org ON documents FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());
CREATE POLICY document_versions_org ON document_versions FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- Passports can also share (non-sensitive) documents.
ALTER TABLE passport_shares DROP CONSTRAINT passport_shares_sections_check;
ALTER TABLE passport_shares ADD CONSTRAINT passport_shares_sections_check CHECK (
  cardinality(sections) > 0
  AND sections <@ ARRAY['location', 'cadastre', 'notes', 'crops', 'trees', 'tree_positions', 'timeline',
                        'activities', 'production', 'costs', 'documents']
);
