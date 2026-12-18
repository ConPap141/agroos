import { BadRequestException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Actor } from '../auth/types';

export interface AuditEntry {
  orgId: string | null;
  entityType: string;
  entityId?: string | null;
  action: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Writes audit events inside the caller's transaction, so the event and the
 * change it describes commit or roll back together.
 */
@Injectable()
export class AuditService {
  async record(client: PoolClient, actor: Actor, entry: AuditEntry): Promise<void> {
    await client.query(
      `INSERT INTO audit_events (org_id, actor_user_id, entity_type, entity_id, action, before, after, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        entry.orgId,
        actor.userId,
        entry.entityType,
        entry.entityId ?? null,
        entry.action,
        entry.before === undefined ? null : JSON.stringify(entry.before),
        entry.after === undefined ? null : JSON.stringify(entry.after),
        actor.ip ?? null,
        actor.userAgent ?? null,
      ],
    );
  }

  async list(client: PoolClient, query: { entityType?: string; limit: number; cursor?: string }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (query.entityType) {
      params.push(query.entityType);
      where.push(`e.entity_type = $${params.length}`);
    }
    if (query.cursor) {
      const [at, id] = decodeCursor(query.cursor);
      params.push(at, id);
      where.push(`(e.at, e.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(query.limit + 1);
    const { rows } = await client.query(
      `SELECT e.id, e.actor_user_id, e.entity_type, e.entity_id, e.action, e.before, e.after, e.at,
              coalesce(nullif(u.full_name, ''), u.email) AS actor_name
       FROM audit_events e LEFT JOIN users u ON u.id = e.actor_user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY e.at DESC, e.id DESC
       LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map((r) => ({
      id: r.id,
      actorUserId: r.actor_user_id,
      actorName: r.actor_name,
      entityType: r.entity_type,
      entityId: r.entity_id,
      action: r.action,
      before: r.before,
      after: r.after,
      at: r.at,
    }));
    const last = items[items.length - 1];
    return { items, nextCursor: hasMore && last ? encodeCursor(last.at, last.id) : null };
  }
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${new Date(at).toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor: string): [string, string] {
  const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new BadRequestException({ message: 'Invalid cursor', code: 'invalid_cursor' });
  }
  return [at, id];
}
