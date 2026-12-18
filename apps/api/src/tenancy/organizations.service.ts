import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { CreateOrganizationInput, UpdateOrganizationInput } from '@agroos/shared';
import { AuditService } from '../audit/audit.service';
import type { Actor, TenantContext } from '../auth/types';
import { APP_CONFIG, AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { EntitlementsService } from '../entitlements/entitlements.service';

export function toOrganization(r: Record<string, any>) {
  return {
    id: r.id,
    name: r.name,
    taxId: r.tax_id,
    countryCode: r.country_code,
    defaultCurrency: r.default_currency,
    defaultLocale: r.default_locale,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ...(r.role !== undefined ? { myRole: r.role } : {}),
  };
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Creates the organization, its subscription and the caller's owner membership atomically. */
  async create(actor: Actor, input: CreateOrganizationInput) {
    const orgId = randomUUID();
    return this.db.tx({ userId: actor.userId, orgId }, async (c) => {
      const { rows: orgRows } = await c.query(
        `INSERT INTO organizations (id, name, tax_id, country_code, default_currency, default_locale, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [orgId, input.name, input.taxId ?? null, input.countryCode, input.defaultCurrency, input.defaultLocale, actor.userId],
      );
      const { rows: planRows } = await c.query('SELECT id FROM subscription_plans WHERE key = $1 AND is_active', [
        this.config.DEFAULT_PLAN_KEY,
      ]);
      if (!planRows[0]) throw new InternalServerErrorException(`Default plan "${this.config.DEFAULT_PLAN_KEY}" not found`);
      await c.query(`INSERT INTO org_subscriptions (org_id, plan_id, status) VALUES ($1, $2, 'active')`, [
        orgId,
        planRows[0].id,
      ]);
      const { rows: memberRows } = await c.query(
        `INSERT INTO memberships (org_id, user_id, role_id)
         SELECT $1, $2, id FROM roles WHERE key = 'owner' AND org_id IS NULL
         RETURNING id`,
        [orgId, actor.userId],
      );

      const org = toOrganization({ ...orgRows[0], role: 'owner' });
      await this.audit.record(c, actor, { orgId, entityType: 'organization', entityId: orgId, action: 'created', after: org });
      await this.audit.record(c, actor, {
        orgId,
        entityType: 'membership',
        entityId: memberRows[0].id,
        action: 'created',
        after: { userId: actor.userId, role: 'owner' },
      });
      return org;
    });
  }

  async listMine(userId: string) {
    return this.db.tx({ userId }, async (c) => {
      const { rows } = await c.query(
        `SELECT o.*, r.key AS role
         FROM memberships m
         JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
         LEFT JOIN roles r ON r.id = m.role_id
         WHERE m.user_id = $1 AND m.status = 'active'
         ORDER BY o.name`,
        [userId],
      );
      return rows.map(toOrganization);
    });
  }

  async get(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, async (c) => {
      const { rows } = await c.query('SELECT * FROM organizations WHERE id = $1', [tenant.orgId]);
      return toOrganization({ ...rows[0], role: tenant.role });
    });
  }

  async update(actor: Actor, tenant: TenantContext, input: UpdateOrganizationInput) {
    const columns: Record<keyof UpdateOrganizationInput, string> = {
      name: 'name',
      taxId: 'tax_id',
      defaultCurrency: 'default_currency',
      defaultLocale: 'default_locale',
    };
    const sets: string[] = [];
    const params: unknown[] = [tenant.orgId];
    for (const [key, column] of Object.entries(columns) as [keyof UpdateOrganizationInput, string][]) {
      if (input[key] !== undefined) {
        params.push(input[key]);
        sets.push(`${column} = $${params.length}`);
      }
    }
    return this.db.tx({ userId: actor.userId, orgId: tenant.orgId }, async (c) => {
      const before = (await c.query('SELECT * FROM organizations WHERE id = $1 FOR UPDATE', [tenant.orgId])).rows[0];
      const { rows } = await c.query(`UPDATE organizations SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
      const after = toOrganization({ ...rows[0], role: tenant.role });
      await this.audit.record(c, actor, {
        orgId: tenant.orgId,
        entityType: 'organization',
        entityId: tenant.orgId,
        action: 'updated',
        before: toOrganization(before),
        after,
      });
      return after;
    });
  }

  async getEntitlements(userId: string, tenant: TenantContext) {
    return this.db.tx({ userId, orgId: tenant.orgId }, (c) => this.entitlements.get(c, tenant.orgId));
  }
}
