import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { dimensionOf, fromBase, sameDimension, StockMovementInput, toBase } from '@agroos/shared';
import type { PoolClient } from 'pg';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { DbService } from '../db/db.service';

type Unit = Parameters<typeof toBase>[1];

export function toBalance(r: Record<string, any>) {
  const unit = r.default_unit as Unit;
  const balance = fromBase(Number(r.balance_base), unit);
  const threshold = r.low_stock_threshold === null || r.low_stock_threshold === undefined ? null : fromBase(Number(r.low_stock_threshold), unit);
  return {
    id: r.id,
    productId: r.id,
    name: r.name,
    kind: r.kind,
    status: r.status,
    unit,
    balance,
    lowStockThreshold: threshold,
    low: threshold !== null && balance <= threshold,
    negative: balance < 0,
    lastMovementAt: r.last_movement_at ?? null,
    updatedAt: r.updated_at,
  };
}

export const STOCK_SELECT = 'SELECT s.* FROM stock_balances s';

const MOVEMENT_LABEL = { receipt: 'receipt', adjustment: 'adjustment', usage: 'usage', usage_reversal: 'usage_reversal' } as const;

@Injectable()
export class InventoryService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  // ---------- automatic deduction (called inside the activity's own transaction) ----------

  /**
   * Takes the product lines of a recorded activity out of stock. Lines of the same product are added together.
   * Products not tracked are left alone; a line in a unit of another kind (litres for a product counted in kg)
   * cannot be converted, so it is left out and noted in the audit trail rather than guessed.
   */
  async applyUsage(c: PoolClient, actor: Actor, orgId: string, activityId: string, occurredOn: string): Promise<void> {
    const { rows: lines } = await c.query('SELECT product_id, quantity, unit FROM activity_products WHERE activity_id = $1', [activityId]);
    const byProduct = new Map<string, { base: number; skipped: string[] }>();
    // Lock every product involved, always in the same order. FOR NO KEY UPDATE does not clash with the
    // key-share lock the product lines take on the same row, so concurrent activities queue instead of deadlocking.
    const products = new Map<string, any>();
    for (const productId of [...new Set<string>(lines.map((l) => l.product_id))].sort()) {
      products.set(productId, (await c.query('SELECT id, track_stock, default_unit FROM products WHERE id = $1 AND org_id = $2 FOR NO KEY UPDATE', [productId, orgId])).rows[0]);
    }
    for (const l of lines) {
      const p = products.get(l.product_id);
      if (!p?.track_stock) continue;
      const entry = byProduct.get(l.product_id) ?? { base: 0, skipped: [] };
      if (!sameDimension(l.unit, p.default_unit)) entry.skipped.push(`${Number(l.quantity)} ${l.unit}`);
      else entry.base += toBase(Number(l.quantity), l.unit);
      byProduct.set(l.product_id, entry);
    }
    for (const [productId, e] of byProduct) {
      if (e.skipped.length) {
        await this.audit.record(c, actor, { orgId, entityType: 'stock', entityId: productId, action: 'usage_skipped', after: { activityId, unconverted: e.skipped } });
      }
      if (e.base <= 0) continue;
      await c.query(
        `INSERT INTO stock_movements (org_id, product_id, kind, qty_base, activity_id, occurred_on, created_by)
         VALUES ($1, $2, 'usage', $3, $4, $5::date, $6) ON CONFLICT DO NOTHING`,
        [orgId, productId, -e.base, activityId, occurredOn, actor.userId],
      );
    }
  }

  /** Puts back exactly what this activity version took (when it is corrected or voided). Safe to repeat. */
  async reverseUsage(c: PoolClient, actor: Actor, orgId: string, activityId: string, occurredOn: string): Promise<void> {
    await c.query(
      `INSERT INTO stock_movements (org_id, product_id, kind, qty_base, activity_id, occurred_on, created_by)
       SELECT u.org_id, u.product_id, 'usage_reversal', -u.qty_base, u.activity_id, $3::date, $4
       FROM stock_movements u WHERE u.activity_id = $1 AND u.org_id = $2 AND u.kind = 'usage'
       ON CONFLICT DO NOTHING`,
      [activityId, orgId, occurredOn, actor.userId],
    );
  }

  // ---------- reading ----------

  list(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(`${STOCK_SELECT} WHERE s.org_id = $1 ORDER BY s.status, lower(s.name)`, [tenant.orgId]);
      return { items: rows.map(toBalance) };
    });
  }

  movements(userId: string, tenant: TenantContext, productId: string) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const product = await this.balanceOf(c, tenant.orgId, productId);
      const unit = product.unit as Unit;
      const { rows } = await c.query(
        `SELECT m.*, a.type AS activity_type, a.chain_id, p.name AS parcel_name, coalesce(nullif(u.full_name, ''), u.email) AS user_name
         FROM stock_movements m
         LEFT JOIN activities a ON a.id = m.activity_id
         LEFT JOIN parcels p ON p.id = a.parcel_id
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.product_id = $1 AND m.org_id = $2 ORDER BY m.created_at DESC, m.id LIMIT 200`,
        [productId, tenant.orgId],
      );
      return {
        product,
        movements: rows.map((r) => ({
          id: r.id,
          kind: MOVEMENT_LABEL[r.kind as keyof typeof MOVEMENT_LABEL],
          quantity: fromBase(Number(r.qty_base), unit),
          unit,
          occurredOn: r.occurred_on instanceof Date ? r.occurred_on.toISOString().slice(0, 10) : String(r.occurred_on).slice(0, 10),
          note: r.note,
          costMinor: r.cost_minor === null ? null : Number(r.cost_minor),
          activityId: r.activity_id,
          activityType: r.activity_type,
          parcelName: r.parcel_name,
          createdBy: r.user_name,
          createdAt: r.created_at,
        })),
      };
    });
  }

  private async balanceOf(c: PoolClient, orgId: string, productId: string) {
    const r = (await c.query(`${STOCK_SELECT} WHERE s.id = $1 AND s.org_id = $2`, [productId, orgId])).rows[0];
    if (!r) throw new NotFoundException({ message: 'This product has no stock book yet', code: 'stock_not_tracked' });
    return toBalance(r);
  }

  // ---------- manual movements ----------

  /** A receipt (goods arrived) or a count (what is really on the shelf). The first one turns tracking on. */
  addMovement(actor: Actor, tenant: TenantContext, productId: string, input: StockMovementInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const p = (await c.query('SELECT id, default_unit, status FROM products WHERE id = $1 AND org_id = $2 FOR NO KEY UPDATE', [productId, tenant.orgId])).rows[0];
      if (!p) throw new NotFoundException({ message: 'Product not found', code: 'product_not_found' });
      if (p.status !== 'active') throw new ConflictException({ message: 'The product is archived', code: 'product_archived' });
      if (!sameDimension(input.unit, p.default_unit)) {
        throw new UnprocessableEntityException({ message: `This product is counted in ${dimensionOf(p.default_unit)} units`, code: 'unit_mismatch' });
      }
      await c.query('UPDATE products SET track_stock = true WHERE id = $1 AND NOT track_stock', [productId]);
      const base = toBase(input.quantity, input.unit);
      const on = input.occurredOn ?? new Date().toISOString().slice(0, 10);
      let kind: 'receipt' | 'adjustment';
      let qty: number;
      if (input.kind === 'receipt') {
        kind = 'receipt';
        qty = base;
      } else {
        kind = 'adjustment';
        const cur = Number((await c.query('SELECT coalesce(sum(qty_base), 0) AS b FROM stock_movements WHERE product_id = $1', [productId])).rows[0].b);
        qty = Math.round((base - cur) * 1000) / 1000;
        if (qty === 0) return { changed: false, product: await this.balanceOf(c, tenant.orgId, productId) };
      }
      await c.query(
        `INSERT INTO stock_movements (org_id, product_id, kind, qty_base, occurred_on, cost_minor, note, created_by)
         VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8)`,
        [tenant.orgId, productId, kind, qty, on, input.kind === 'receipt' ? input.costMinor ?? null : null, input.note || null, actor.userId],
      );
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'stock',
        entityId: productId,
        action: input.kind === 'receipt' ? 'received' : 'counted',
        after: { quantity: input.quantity, unit: input.unit, note: input.note ?? null },
      });
      return { changed: true, product: await this.balanceOf(c, tenant.orgId, productId) };
    });
  }
}
