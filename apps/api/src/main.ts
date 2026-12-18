import { createApp } from './bootstrap';
import { loadConfig } from './config/config';

import { existsSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  const envFile = join(process.cwd(), '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const config = loadConfig();
  const app = await createApp({ config });
  await app.listen(config.PORT);
  console.log(`AgroOS API on http://localhost:${config.PORT}/api/v1  (docs: /api/docs)`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
