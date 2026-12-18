import { ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';

export type LimitKey = 'max_members' | 'max_farms' | 'max_parcels';

export interface Entitlements {
  plan: string;
  status: string;
  limits: Record<string, number | null>;
  features: Record<string, boolean>;
}

/**
 * Subscription entitlements, enforced on the backend. Limits come from the
 * plan, overridden by per-organization custom_limits (Enterprise).
 */
@Injectable()
export class EntitlementsService {
  async get(client: PoolClient, orgId: string): Promise<Entitlements> {
    const { rows } = await client.query(
      `SELECT p.key, s.status, p.limits || s.custom_limits AS limits, p.features
       FROM org_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
       WHERE s.org_id = $1`,
      [orgId],
    );
    const row = rows[0];
    if (!row) throw new ForbiddenException({ message: 'Organization has no subscription', code: 'no_subscription' });
    return { plan: row.key, status: row.status, limits: row.limits, features: row.features };
  }

  /** Throws unless the organization's plan includes the feature (e.g. "tree_inventory"). */
  async assertFeature(client: PoolClient, orgId: string, feature: string) {
    const ent = await this.get(client, orgId);
    if (ent.status === 'cancelled' || ent.status === 'past_due') {
      throw new ForbiddenException({ message: 'Subscription is not active', code: 'subscription_inactive' });
    }
    if (!ent.features[feature]) {
      throw new ForbiddenException({
        message: `Your ${ent.plan} plan does not include this feature. Upgrade to use it.`,
        code: 'plan_feature',
        feature,
      });
    }
  }

  /** Throws if adding `adding` more units would exceed the plan limit. */
  async assertWithinLimit(client: PoolClient, orgId: string, key: LimitKey, current: number, adding = 1) {
    const ent = await this.get(client, orgId);
    if (ent.status === 'cancelled' || ent.status === 'past_due') {
      throw new ForbiddenException({ message: 'Subscription is not active', code: 'subscription_inactive' });
    }
    const limit = ent.limits[key];
    if (limit !== null && limit !== undefined && current + adding > limit) {
      throw new ForbiddenException({
        message: `Your ${ent.plan} plan allows ${limit} for ${key}. Upgrade to add more.`,
        code: 'plan_limit',
        limit: key,
        max: limit,
      });
    }
  }
}
