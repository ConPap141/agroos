-- 013: inventory. Stock of products (sprays, fertilizer, seed...) as an append-only ledger.
--
-- Rules:
--   * Nothing is edited or deleted. The balance is the sum of the movements.
--   * Quantities are stored in a base unit per kind of measure (g, ml, pcs, h), signed.
--   * Recording an activity with product lines adds "usage" movements automatically; correcting or voiding
--     the activity adds "usage_reversal" movements that undo exactly what was taken. One usage and one
--     reversal at most per activity version and product (a repeated send can never deduct twice).
--   * Only products with track_stock are deducted. The first receipt or count turns tracking on.
--   * Stock can go below zero: the book never blocks work in the field, it shows the shortfall.

ALTER TABLE products
  ADD COLUMN track_stock boolean NOT NULL DEFAULT false,
  ADD COLUMN low_stock_threshold numeric(20, 3) CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 0);

CREATE TABLE stock_movements (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  product_id   uuid NOT NULL REFERENCES products(id),
  kind         text NOT NULL CHECK (kind IN ('receipt', 'adjustment', 'usage', 'usage_reversal')),
  qty_base     numeric(20, 3) NOT NULL,
  activity_id  uuid REFERENCES activities(id),
  occurred_on  date NOT NULL DEFAULT current_date,
  cost_minor   bigint CHECK (cost_minor IS NULL OR cost_minor >= 0),
  note         text CHECK (char_length(note) <= 500),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'receipt' OR qty_base > 0),
  CHECK (kind <> 'usage' OR qty_base < 0),
  CHECK (kind <> 'usage_reversal' OR qty_base > 0),
  CHECK ((kind IN ('usage', 'usage_reversal')) = (activity_id IS NOT NULL))
);
CREATE INDEX stock_movements_product_idx ON stock_movements (org_id, product_id, created_at DESC);
CREATE UNIQUE INDEX stock_usage_once ON stock_movements (activity_id, product_id, kind) WHERE kind IN ('usage', 'usage_reversal');

CREATE OR REPLACE FUNCTION stock_movements_same_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM products p WHERE p.id = NEW.product_id AND p.org_id = NEW.org_id)
     OR (NEW.activity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM activities a WHERE a.id = NEW.activity_id AND a.org_id = NEW.org_id)) THEN
    RAISE EXCEPTION 'cross-organization reference rejected' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movements_same_org_check BEFORE INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_same_org();

-- The ledger cannot be changed even by mistake.
CREATE OR REPLACE FUNCTION stock_movements_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock movements are never changed or deleted' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER stock_movements_no_change BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_immutable();

GRANT SELECT, INSERT ON stock_movements TO agroos_app;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_org ON stock_movements FOR ALL TO agroos_app USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id());

-- Balance per tracked product, with the time of the latest change (for the phone's "changed since").
-- security_invoker: the caller's row level security applies, so it only ever shows their organization.
CREATE VIEW stock_balances WITH (security_invoker = true) AS
SELECT p.id, p.org_id, p.name, p.kind, p.default_unit, p.status, p.low_stock_threshold,
       coalesce(sum(m.qty_base), 0)::numeric(20, 3) AS balance_base,
       greatest(p.updated_at, max(m.created_at)) AS updated_at,
       max(m.created_at) AS last_movement_at
FROM products p
LEFT JOIN stock_movements m ON m.product_id = p.id
WHERE p.track_stock
GROUP BY p.id;
GRANT SELECT ON stock_balances TO agroos_app;
