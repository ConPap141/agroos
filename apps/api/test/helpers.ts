import { INestApplication } from '@nestjs/common';
import { SignJWT } from 'jose';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/bootstrap';
import { loadConfig } from '../src/config/config';
import { CaptureMailer } from '../src/mail/mailer';
import type { EmailConfirmation } from '../src/auth/email-confirmation';

/** Stands in for Supabase's "has this user confirmed their email?". Everyone has, unless listed. */
export class FakeEmailConfirmation implements EmailConfirmation {
  readonly unconfirmed = new Set<string>();
  async isConfirmed(_token: string, email: string): Promise<boolean> {
    return !this.unconfirmed.has(email);
  }
}

export const TEST_OWNER_URL =
  process.env.TEST_DATABASE_OWNER_URL ?? 'postgres://agroos_owner:devowner@localhost:5432/agroos_test';
export const TEST_APP_URL = process.env.TEST_DATABASE_URL ?? 'postgres://agroos_app:devapp@localhost:5432/agroos_test';

const SECRET = 'test-secret-that-is-long-enough-0123456789';
const ISSUER = 'https://test.local/auth/v1';

export const testConfig = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: TEST_APP_URL,
  AUTH_JWT_SECRET: SECRET,
  AUTH_ISSUER: ISSUER,
  AUTH_AUDIENCE: 'authenticated',
  APP_BASE_URL: 'http://localhost:3000',
  MAILER_DRIVER: 'capture',
  STORAGE_DIR: join(tmpdir(), 'agroos-test-files'),
  UPLOAD_MAX_MB: '2',
  SYNC_SAFETY_LAG_MS: '0',
});

/** Mints an access token shaped like Supabase Auth's. */
export async function tokenFor(
  sub: string,
  email: string,
  opts: { secret?: string; expiresIn?: string; issuer?: string; aal?: string } = {},
): Promise<string> {
  return new SignJWT({ email, role: 'authenticated', aal: opts.aal ?? 'aal1' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '10m')
    .sign(new TextEncoder().encode(opts.secret ?? SECRET));
}

export interface TestUser {
  email: string;
  token: string;
}

export async function makeUser(name: string): Promise<TestUser> {
  const email = `${name}@example.test`;
  return { email, token: await tokenFor(`auth-${name}`, email) };
}

export interface TestContext {
  app: INestApplication;
  mailer: CaptureMailer;
  emails: FakeEmailConfirmation;
  owner: Pool;
  http: ReturnType<typeof request>;
  close(): Promise<void>;
}

export async function startApp(): Promise<TestContext> {
  const mailer = new CaptureMailer();
  const emails = new FakeEmailConfirmation();
  const app = await createApp({ config: testConfig, mailer, emailConfirmation: emails });
  await app.init();
  const owner = new Pool({ connectionString: TEST_OWNER_URL });
  return {
    app,
    mailer,
    emails,
    owner,
    http: request(app.getHttpServer()),
    async close() {
      await app.close();
      await owner.end();
    },
  };
}

export const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.token}` });

/** Test-only: change an organization's plan directly in the database. */
export async function setPlan(owner: Pool, orgId: string, plan: string) {
  await owner.query(
    `UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = $2) WHERE org_id = $1`,
    [orgId, plan],
  );
}

export function tokenFromMail(mailer: CaptureMailer, to: string): string {
  const mail = [...mailer.sent].reverse().find((m) => m.to === to);
  if (!mail) throw new Error(`No invitation email captured for ${to}`);
  return new URL(mail.acceptUrl).hash.replace('#token=', '');
}
