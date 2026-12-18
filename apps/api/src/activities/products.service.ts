import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { fromBase, sameDimension, toBase } from '@agroos/shared';
import type { CreateProductInput, UpdateProductInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { mapPgError } from '../common/pg-errors';
import { DbService } from '../db/db.service';

export function toProduct(r: Record<string, any>) {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    activeIngredient: r.active_ingredient,
    authorizationNumber: r.authorization_number,
    manufacturer: r.manufacturer,
    defaultUnit: r.default_unit,
    phiDays: r.phi_days,
    reentryHours: r.reentry_hours,
    notes: r.notes,
    status: r.status,
    trackStock: Boolean(r.track_stock),
    lowStockThreshold: r.low_stock_threshold === null || r.low_stock_threshold === undefined ? null : fromBase(Number(r.low_stock_threshold), r.default_unit),
    usedCount: r.used_count === undefined ? undefined : Number(r.used_count),
    createdAt: r.created_at,
  };
}

/** The organization's catalogue of products used in activities (sprays, fertilizers, seed...). */
@Injectable()
export class ProductsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  list(userId: string, tenant: TenantContext, includeArchived: boolean) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query(
        `SELECT p.*, (SELECT count(*) FROM activity_products ap
                      JOIN activities a ON a.id = ap.activity_id AND a.status = 'recorded'
                      WHERE ap.product_id = p.id) AS used_count
         FROM products p WHERE p.org_id = $1 ${includeArchived ? '' : `AND p.status = 'active'`}
         ORDER BY p.status, lower(p.name)`,
        [tenant.orgId],
      );
      return rows.map(toProduct);
    });
  }

  create(actor: Actor, tenant: TenantContext, input: CreateProductInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c
        .query(
          `INSERT INTO products (org_id, name, kind, active_ingredient, authorization_number, manufacturer,
                                 default_unit, phi_days, reentry_hours, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [
            tenant.orgId,
            input.name,
            input.kind,
            input.activeIngredient || null,
            input.authorizationNumber || null,
            input.manufacturer || null,
            input.defaultUnit,
            input.phiDays ?? null,
            input.reentryHours ?? null,
            input.notes || null,
            actor.userId,
          ],
        )
        .catch((e) => mapPgError(e, 'product_name_taken'));
      const product = toProduct(rows[0]);
      await this.audit.record(c, actor, { orgId: tenant.orgId, entityType: 'product', entityId: product.id, action: 'created', after: product });
      return product;
    });
  }

  update(actor: Actor, tenant: TenantContext, productId: string, input: UpdateProductInput) {
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = (await c.query('SELECT * FROM products WHERE id = $1 AND org_id = $2 FOR UPDATE', [productId, tenant.orgId])).rows[0];
      if (!before) throw new NotFoundException({ message: 'Product not found', code: 'product_not_found' });
      const cols: Record<string, string> = {
        name: 'name',
        activeIngredient: 'active_ingredient',
        authorizationNumber: 'authorization_number',
        manufacturer: 'manufacturer',
        defaultUnit: 'default_unit',
        phiDays: 'phi_days',
        reentryHours: 'reentry_hours',
        notes: 'notes',
        status: 'status',
      };
      // A product with stock movements keeps the same kind of unit (kg to g is fine, kg to litres is not).
      if (input.defaultUnit && input.defaultUnit !== before.default_unit && !sameDimension(input.defaultUnit, before.default_unit)) {
        const has = (await c.query('SELECT 1 FROM stock_movements WHERE product_id = $1 LIMIT 1', [productId])).rowCount;
        if (has) throw new ConflictException({ message: 'The stock book uses another kind of unit', code: 'unit_locked_by_stock' });
      }
      const sets: string[] = [];
      const params: unknown[] = [productId];
      if (input.lowStockThreshold !== undefined) {
        params.push(input.lowStockThreshold === null ? null : toBase(input.lowStockThreshold, (input.defaultUnit ?? before.default_unit) as any));
        sets.push(`low_stock_threshold = $${params.length}`);
      }
      for (const [k, col] of Object.entries(cols)) {
        const v = (input as Record<string, unknown>)[k];
        if (v === undefined) continue;
        params.push(v === '' ? null : v);
        sets.push(`${col} = $${params.length}`);
      }
      if (sets.length === 0) return toProduct(before);
      const { rows } = await c
        .query(`UPDATE products SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params)
        .catch((e) => mapPgError(e, 'product_name_taken'));
      const after = toProduct(rows[0]);
      // Past activities keep the product as it was when used (snapshot on each product line).
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'product',
        entityId: productId,
        action: 'updated',
        before: toProduct(before),
        after,
      });
      return after;
    });
  }
}
