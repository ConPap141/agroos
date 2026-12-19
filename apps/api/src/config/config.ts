import { z } from 'zod';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    CORS_ORIGINS: z.string().default('http://localhost:3000'),
    DATABASE_URL: z.string().min(1),
    AUTH_JWKS_URL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
    AUTH_JWT_SECRET: z.string().optional().or(z.literal('').transform(() => undefined)),
    AUTH_ISSUER: z.string().min(1),
    AUTH_AUDIENCE: z.string().min(1).default('authenticated'),
    APP_BASE_URL: z.string().url().default('http://localhost:3000'),
    INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(168),
    DEFAULT_PLAN_KEY: z.string().default('starter'),
    MAILER_DRIVER: z.enum(['log', 'capture', 'resend']).default('log'),
    RESEND_API_KEY: z.string().optional(),
    /** Sender shown on emails, e.g. "AgroOS <no-reply@yourdomain.gr>". The domain must be verified with the provider. */
    MAIL_FROM: z.string().optional(),
    /** Where uploaded photos and documents are kept. "local" = a folder on this computer (development). */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    S3_BUCKET: z.string().optional(),
    S3_REGION: z.string().default('auto'),
    S3_ENDPOINT: z.string().url().optional().or(z.literal('').transform(() => undefined)),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    /**
     * Number of reverse proxies in front of the API, so rate limits and logs see the visitor's
     * address instead of the proxy's. Hosts such as Render, Railway and Fly put exactly one proxy
     * in front of the app, so production defaults to 1; development defaults to 0 (no proxy).
     * Set 0 in production only if the API is reached directly. Never set it higher than the real
     * number of proxies: visitors could then fake their address with an X-Forwarded-For header.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).optional(),
    /** Sync hands out changes only once they are this old, so a slow transaction is never skipped. */
    SYNC_SAFETY_LAG_MS: z.coerce.number().int().min(0).max(30_000).default(2000),
    /** Requests per minute per client address. */
    RATE_LIMIT_PER_MIN: z.coerce.number().int().min(10).max(5000).default(120),
    STORAGE_DIR: z.string().default('.data/files'),
    /** Largest single upload, in megabytes. */
    UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(100).default(15),
  })
  .superRefine((env, ctx) => {
    if (!env.AUTH_JWKS_URL && !env.AUTH_JWT_SECRET) {
      ctx.addIssue({ code: 'custom', message: 'Set AUTH_JWKS_URL or AUTH_JWT_SECRET' });
    }
    if (env.AUTH_JWT_SECRET && env.AUTH_JWT_SECRET.length < 32) {
      ctx.addIssue({ code: 'custom', message: 'AUTH_JWT_SECRET must be at least 32 characters' });
    }
    if (env.MAILER_DRIVER === 'resend' && (!env.RESEND_API_KEY || !env.MAIL_FROM)) {
      ctx.addIssue({ code: 'custom', message: 'MAILER_DRIVER=resend needs RESEND_API_KEY and MAIL_FROM' });
    }
    if (env.STORAGE_DRIVER === 's3' && (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({ code: 'custom', message: 'STORAGE_DRIVER=s3 needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY' });
    }
    if (env.NODE_ENV === 'production') {
      if (env.MAILER_DRIVER !== 'resend') {
        ctx.addIssue({ code: 'custom', message: 'Production needs a real email provider (MAILER_DRIVER=resend)' });
      }
      if (env.STORAGE_DRIVER !== 's3') {
        ctx.addIssue({ code: 'custom', message: 'Production needs cloud file storage (STORAGE_DRIVER=s3)' });
      }
      if (!env.APP_BASE_URL.startsWith('https://')) {
        ctx.addIssue({ code: 'custom', message: 'APP_BASE_URL must be https in production' });
      }
      if (env.CORS_ORIGINS.split(',').some((o) => !o.trim().startsWith('https://'))) {
        ctx.addIssue({ code: 'custom', message: 'CORS_ORIGINS must be https origins in production' });
      }
      if (env.AUTH_JWT_SECRET && !env.AUTH_JWKS_URL) {
        ctx.addIssue({ code: 'custom', message: 'Production should verify tokens with AUTH_JWKS_URL, not a shared secret' });
      }
    }
  });

export type AppConfig = Omit<z.infer<typeof EnvSchema>, 'TRUST_PROXY'> & { TRUST_PROXY: number };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`).join('\n  ');
    throw new Error(`Invalid configuration:\n  ${issues}`);
  }
  const cfg = parsed.data;
  return { ...cfg, TRUST_PROXY: cfg.TRUST_PROXY ?? (cfg.NODE_ENV === 'production' ? 1 : 0) };
}

export const APP_CONFIG = Symbol('APP_CONFIG');
