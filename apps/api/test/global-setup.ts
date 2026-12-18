import { Client } from 'pg';
import { migrate } from '../src/db/migrate';
import { TEST_OWNER_URL } from './helpers';

/** Migrates the test database and clears tenant data before the suite. */
export default async function globalSetup() {
  await migrate(TEST_OWNER_URL, () => undefined);
  const c = new Client({ connectionString: TEST_OWNER_URL });
  await c.connect();
  try {
    await c.query(`
      TRUNCATE stock_movements, document_versions, advice_messages;
      DELETE FROM documents;
      DELETE FROM advice;
      UPDATE tasks SET next_task_id = NULL;
      DELETE FROM tasks;
      DELETE FROM passport_shares;
      DELETE FROM attachments;
      DELETE FROM activity_plants;
      DELETE FROM activity_products;
      DELETE FROM activities;
      DELETE FROM products;
      DELETE FROM plant_group_members;
      DELETE FROM plant_groups;
      DELETE FROM plant_events;
      DELETE FROM plants;
      DELETE FROM org_plant_counters;
      DELETE FROM crop_seasons;
      DELETE FROM crop_varieties WHERE org_id IS NOT NULL;
      DELETE FROM crop_categories WHERE org_id IS NOT NULL;
      DELETE FROM parcel_cadastral_links;
      DELETE FROM cadastral_references;
      UPDATE parcels SET current_boundary_version_id = NULL;
      DELETE FROM parcel_boundary_versions;
      DELETE FROM parcels;
      DELETE FROM farms;
      DELETE FROM audit_events;
      DELETE FROM invitations;
      DELETE FROM memberships;
      DELETE FROM org_subscriptions;
      DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE org_id IS NOT NULL);
      DELETE FROM roles WHERE org_id IS NOT NULL;
      DELETE FROM organizations;
      DELETE FROM users;
    `);
  } finally {
    await c.end();
  }
}
