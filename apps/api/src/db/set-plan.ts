/**
 * Development helper: change an organization's subscription plan.
 *   pnpm --filter @agroos/api set-plan "<organization name or id>" business
 * Uses DATABASE_OWNER_URL. Real plan changes will come from the billing integration.
 */
import { Client } from 'pg';

async function main() {
  const [org, plan] = process.argv.slice(2);
  if (!org || !plan) {
    console.error('Usage: set-plan "<organization name or id>" <starter|pro|business|enterprise>');
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run with NODE_ENV=production');
    process.exit(1);
  }
  const url = process.env.DATABASE_OWNER_URL;
  if (!url) throw new Error('DATABASE_OWNER_URL is not set');
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const { rows } = await c.query(
      `UPDATE org_subscriptions s SET plan_id = p.id
       FROM subscription_plans p, organizations o
       WHERE p.key = $2 AND o.id = s.org_id AND (o.id::text = $1 OR o.name = $1)
       RETURNING o.name`,
      [org, plan],
    );
    if (rows.length === 0) console.error('No matching organization or plan.');
    else console.log(`${rows.map((r) => r.name).join(', ')} -> ${plan}`);
  } finally {
    await c.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
