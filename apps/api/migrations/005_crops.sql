-- 005: universal crop management (spec Part 6).
--
-- crop_categories  : configurable taxonomy; each category has a cultivation model
--                    (individual plants, area, rows, custom). System rows + per-org custom rows.
-- crop_varieties   : species + optional variety, system catalogue + per-org custom entries.
-- crop_seasons     : one crop on one parcel for a period of time. History (rotation) is the
--                    list of seasons over time; nothing is deleted, mistakes are "cancelled".

CREATE TABLE crop_categories (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid REFERENCES organizations(id),
  key               text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,49}$'),
  name_el           text NOT NULL CHECK (char_length(name_el) BETWEEN 1 AND 100),
  name_en           text NOT NULL CHECK (char_length(name_en) BETWEEN 1 AND 100),
  cultivation_model text NOT NULL CHECK (cultivation_model IN ('individual', 'area', 'row', 'custom')),
  is_perennial      boolean NOT NULL DEFAULT false,
  sort_order        integer NOT NULL DEFAULT 100,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crop_categories_system_key_uq ON crop_categories (key) WHERE org_id IS NULL;
CREATE UNIQUE INDEX crop_categories_org_key_uq ON crop_categories (org_id, key) WHERE org_id IS NOT NULL;

CREATE TABLE crop_varieties (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid REFERENCES organizations(id),
  category_id     uuid NOT NULL REFERENCES crop_categories(id),
  species_el      text NOT NULL CHECK (char_length(species_el) BETWEEN 1 AND 100),
  species_en      text NOT NULL CHECK (char_length(species_en) BETWEEN 1 AND 100),
  scientific_name text CHECK (char_length(scientific_name) <= 150),
  variety_name    text CHECK (char_length(variety_name) <= 100),
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crop_varieties_uq ON crop_varieties
  (coalesce(org_id, '00000000-0000-0000-0000-000000000000'::uuid), category_id, lower(species_en), lower(coalesce(variety_name, '')));

CREATE TABLE crop_seasons (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id),
  parcel_id          uuid NOT NULL REFERENCES parcels(id),
  variety_id         uuid NOT NULL REFERENCES crop_varieties(id),
  cultivation_model  text NOT NULL CHECK (cultivation_model IN ('individual', 'area', 'row', 'custom')),
  start_date         date NOT NULL,
  -- Exclusive: the crop no longer occupies the parcel from this date.
  end_date           date,
  production_season  text CHECK (production_season ~ '^\d{4}(-\d{4})?$'),
  cultivated_area_m2 numeric(14, 2) NOT NULL CHECK (cultivated_area_m2 > 0),
  planting_density   numeric(12, 3) CHECK (planting_density IS NULL OR planting_density > 0),
  density_unit       text CHECK (density_unit IN ('plants_per_stremma', 'plants_per_ha', 'kg_seed_per_stremma', 'kg_seed_per_ha')),
  row_spacing_m      numeric(6, 2) CHECK (row_spacing_m IS NULL OR row_spacing_m > 0),
  plant_spacing_m    numeric(6, 2) CHECK (plant_spacing_m IS NULL OR plant_spacing_m > 0),
  irrigation_method  text NOT NULL DEFAULT 'none'
                       CHECK (irrigation_method IN ('none', 'drip', 'micro_sprinkler', 'sprinkler', 'surface', 'subsurface', 'other')),
  soil               jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes              text CHECK (char_length(notes) <= 5000),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'cancelled')),
  end_reason         text CHECK (char_length(end_reason) <= 500),
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date > start_date),
  CHECK ((planting_density IS NULL) = (density_unit IS NULL)),
  CHECK ((status = 'ended') = (end_date IS NOT NULL) OR status = 'cancelled')
);
CREATE INDEX crop_seasons_parcel_idx ON crop_seasons (parcel_id, start_date DESC);
CREATE INDEX crop_seasons_org_active_idx ON crop_seasons (org_id) WHERE status = 'active';
CREATE TRIGGER crop_seasons_updated_at BEFORE UPDATE ON crop_seasons FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Largest total area cultivated at the same time on a parcel, over its whole history.
-- Concurrency peaks at some season's start date, so those are the only dates to test.
CREATE OR REPLACE FUNCTION parcel_peak_cultivated_m2(p_parcel_id uuid) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT coalesce(max(total), 0) FROM (
    SELECT d.start_date, sum(cs.cultivated_area_m2) AS total
    FROM (SELECT DISTINCT start_date FROM crop_seasons WHERE parcel_id = p_parcel_id AND status <> 'cancelled') d
    JOIN crop_seasons cs
      ON cs.parcel_id = p_parcel_id AND cs.status <> 'cancelled'
     AND cs.start_date <= d.start_date AND (cs.end_date IS NULL OR cs.end_date > d.start_date)
    GROUP BY d.start_date
  ) t
$$;

-- Database backstop: crops can never occupy more than the parcel (0.5% tolerance for
-- rounding between the user's unit and m²). The API checks first and explains the numbers.
CREATE OR REPLACE FUNCTION crop_seasons_check_area() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parcel_area numeric;
BEGIN
  IF NEW.status = 'cancelled' THEN RETURN NEW; END IF;
  SELECT v.area_m2 INTO parcel_area
  FROM parcels p JOIN parcel_boundary_versions v ON v.id = p.current_boundary_version_id
  WHERE p.id = NEW.parcel_id AND p.org_id = NEW.org_id;
  IF parcel_area IS NULL THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  IF parcel_peak_cultivated_m2(NEW.parcel_id) > parcel_area * 1.005 THEN
    RAISE EXCEPTION 'area_exceeds_parcel' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER crop_seasons_check_area AFTER INSERT OR UPDATE OF cultivated_area_m2, start_date, end_date, status, parcel_id
  ON crop_seasons FOR EACH ROW EXECUTE FUNCTION crop_seasons_check_area();

-- The variety must be a system variety or one of this organization's own.
CREATE OR REPLACE FUNCTION crop_seasons_check_variety() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM crop_varieties WHERE id = NEW.variety_id AND (org_id IS NULL OR org_id = NEW.org_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER crop_seasons_check_variety BEFORE INSERT OR UPDATE OF variety_id ON crop_seasons
  FOR EACH ROW EXECUTE FUNCTION crop_seasons_check_variety();

CREATE OR REPLACE FUNCTION crop_varieties_check_category() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM crop_categories WHERE id = NEW.category_id AND (org_id IS NULL OR org_id = NEW.org_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER crop_varieties_check_category BEFORE INSERT OR UPDATE OF category_id ON crop_varieties
  FOR EACH ROW EXECUTE FUNCTION crop_varieties_check_category();

-- Security
GRANT SELECT, INSERT ON crop_categories, crop_varieties TO agroos_app;
GRANT SELECT, INSERT, UPDATE ON crop_seasons TO agroos_app;
GRANT EXECUTE ON FUNCTION parcel_peak_cultivated_m2(uuid) TO agroos_app;

ALTER TABLE crop_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE crop_varieties ENABLE ROW LEVEL SECURITY;
ALTER TABLE crop_seasons ENABLE ROW LEVEL SECURITY;

CREATE POLICY crop_categories_select ON crop_categories FOR SELECT TO agroos_app
  USING (org_id IS NULL OR org_id = app_org_id());
CREATE POLICY crop_categories_insert ON crop_categories FOR INSERT TO agroos_app
  WITH CHECK (org_id = app_org_id());
CREATE POLICY crop_varieties_select ON crop_varieties FOR SELECT TO agroos_app
  USING (org_id IS NULL OR org_id = app_org_id());
CREATE POLICY crop_varieties_insert ON crop_varieties FOR INSERT TO agroos_app
  WITH CHECK (org_id = app_org_id());
CREATE POLICY crop_seasons_tenant ON crop_seasons FOR ALL TO agroos_app
  USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- System catalogue. Organizations add their own categories and varieties on top.
INSERT INTO crop_categories (key, name_el, name_en, cultivation_model, is_perennial, sort_order) VALUES
  ('olive',       'Ελαιόδεντρα',          'Olive trees',        'individual', true,  10),
  ('citrus',      'Εσπεριδοειδή',         'Citrus',             'individual', true,  20),
  ('fruit_trees', 'Οπωροφόρα',            'Fruit trees',        'individual', true,  30),
  ('nut_trees',   'Ξηροί καρποί',         'Nut trees',          'individual', true,  40),
  ('vineyard',    'Αμπέλια',              'Vineyards',          'row',        true,  50),
  ('vegetables',  'Λαχανικά',             'Vegetables',         'area',       false, 60),
  ('cereals',     'Σιτηρά',               'Cereals',            'area',       false, 70),
  ('legumes',     'Όσπρια & ψυχανθή',     'Legumes',            'area',       false, 80),
  ('greenhouse',  'Θερμοκηπιακά',         'Greenhouse crops',   'area',       false, 90),
  ('industrial',  'Βιομηχανικά φυτά',     'Industrial crops',   'area',       false, 100),
  ('aromatic',    'Αρωματικά φυτά',       'Aromatic plants',    'row',        true,  110),
  ('medicinal',   'Φαρμακευτικά φυτά',    'Medicinal plants',   'area',       true,  120),
  ('other',       'Άλλη καλλιέργεια',     'Other crop',         'custom',     false, 900);

INSERT INTO crop_varieties (category_id, species_el, species_en, scientific_name, variety_name)
SELECT c.id, v.species_el, v.species_en, v.scientific_name, v.variety_name
FROM (VALUES
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Κορωνέικη'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Καλαμών'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Μαστοειδής (Τσουνάτη)'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Μανάκι'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Χονδρολιά Χαλκιδικής'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Κονσερβολιά (Αμφίσσης)'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Αδραμυττινή'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', 'Λιανολιά Κέρκυρας'),
  ('olive', 'Ελιά', 'Olive', 'Olea europaea', NULL),
  ('citrus', 'Πορτοκαλιά', 'Orange', 'Citrus sinensis', 'Navel'),
  ('citrus', 'Πορτοκαλιά', 'Orange', 'Citrus sinensis', 'Valencia'),
  ('citrus', 'Λεμονιά', 'Lemon', 'Citrus limon', 'Μαγιάτικο'),
  ('citrus', 'Μανταρινιά', 'Mandarin', 'Citrus reticulata', 'Κλημεντίνη'),
  ('fruit_trees', 'Ροδακινιά', 'Peach', 'Prunus persica', NULL),
  ('fruit_trees', 'Μηλιά', 'Apple', 'Malus domestica', NULL),
  ('fruit_trees', 'Κερασιά', 'Cherry', 'Prunus avium', NULL),
  ('fruit_trees', 'Ακτινιδιά', 'Kiwi', 'Actinidia deliciosa', 'Hayward'),
  ('fruit_trees', 'Ροδιά', 'Pomegranate', 'Punica granatum', 'Wonderful'),
  ('nut_trees', 'Αμυγδαλιά', 'Almond', 'Prunus dulcis', NULL),
  ('nut_trees', 'Φιστικιά', 'Pistachio', 'Pistacia vera', 'Αιγίνης'),
  ('nut_trees', 'Καρυδιά', 'Walnut', 'Juglans regia', NULL),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Αγιωργίτικο'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Ξινόμαυρο'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Ασύρτικο'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Μοσχοφίλερο'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Σαββατιανό'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Ροδίτης'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Σουλτανίνα'),
  ('vineyard', 'Άμπελος', 'Grapevine', 'Vitis vinifera', 'Κορινθιακή σταφίδα'),
  ('vegetables', 'Τομάτα', 'Tomato', 'Solanum lycopersicum', NULL),
  ('vegetables', 'Πατάτα', 'Potato', 'Solanum tuberosum', NULL),
  ('vegetables', 'Κρεμμύδι', 'Onion', 'Allium cepa', NULL),
  ('vegetables', 'Καρπούζι', 'Watermelon', 'Citrullus lanatus', NULL),
  ('cereals', 'Σκληρό σιτάρι', 'Durum wheat', 'Triticum durum', NULL),
  ('cereals', 'Μαλακό σιτάρι', 'Common wheat', 'Triticum aestivum', NULL),
  ('cereals', 'Κριθάρι', 'Barley', 'Hordeum vulgare', NULL),
  ('cereals', 'Καλαμπόκι', 'Maize', 'Zea mays', NULL),
  ('legumes', 'Φακή', 'Lentil', 'Lens culinaris', NULL),
  ('legumes', 'Ρεβίθι', 'Chickpea', 'Cicer arietinum', NULL),
  ('legumes', 'Φασόλι', 'Bean', 'Phaseolus vulgaris', NULL),
  ('legumes', 'Μηδική', 'Alfalfa', 'Medicago sativa', NULL),
  ('greenhouse', 'Τομάτα θερμοκηπίου', 'Greenhouse tomato', 'Solanum lycopersicum', NULL),
  ('greenhouse', 'Αγγούρι', 'Cucumber', 'Cucumis sativus', NULL),
  ('greenhouse', 'Πιπεριά', 'Pepper', 'Capsicum annuum', NULL),
  ('industrial', 'Βαμβάκι', 'Cotton', 'Gossypium hirsutum', NULL),
  ('industrial', 'Καπνός', 'Tobacco', 'Nicotiana tabacum', NULL),
  ('industrial', 'Ηλίανθος', 'Sunflower', 'Helianthus annuus', NULL),
  ('aromatic', 'Ρίγανη', 'Oregano', 'Origanum vulgare', NULL),
  ('aromatic', 'Λεβάντα', 'Lavender', 'Lavandula angustifolia', NULL),
  ('aromatic', 'Κρόκος', 'Saffron', 'Crocus sativus', 'Κοζάνης'),
  ('medicinal', 'Τσάι του βουνού', 'Greek mountain tea', 'Sideritis scardica', NULL),
  ('medicinal', 'Χαμομήλι', 'Chamomile', 'Matricaria chamomilla', NULL)
) AS v(category_key, species_el, species_en, scientific_name, variety_name)
JOIN crop_categories c ON c.key = v.category_key AND c.org_id IS NULL;
