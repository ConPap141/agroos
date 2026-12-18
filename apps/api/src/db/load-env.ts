// Loads apps/api/.env (if present) for command-line scripts such as migrations.
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const envFile = join(process.cwd(), '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
