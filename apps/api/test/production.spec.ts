import { loadConfig } from '../src/config/config';
import { ResendMailer } from '../src/mail/resend-mailer';
import { S3FileStorage } from '../src/storage/s3-storage';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://x',
  AUTH_JWKS_URL: 'https://example.supabase.co/auth/v1/.well-known/jwks.json',
  AUTH_ISSUER: 'https://example.supabase.co/auth/v1',
  APP_BASE_URL: 'https://app.example.gr',
  CORS_ORIGINS: 'https://app.example.gr',
  MAILER_DRIVER: 'resend',
  RESEND_API_KEY: 're_test',
  MAIL_FROM: 'AgroOS <no-reply@example.gr>',
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'k',
  S3_SECRET_ACCESS_KEY: 's',
} as NodeJS.ProcessEnv;

describe('production configuration', () => {
  it('accepts a complete production setup', () => {
    expect(loadConfig(base).MAILER_DRIVER).toBe('resend');
  });
  it('trusts one proxy by default in production and none in development', () => {
    expect(loadConfig(base).TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...base, TRUST_PROXY: '0' }).TRUST_PROXY).toBe(0);
    expect(loadConfig({ ...base, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2);
    expect(loadConfig({ ...base, NODE_ENV: 'development' }).TRUST_PROXY).toBe(0);
  });
  it.each([
    ['log mailer', { MAILER_DRIVER: 'log' }],
    ['local storage', { STORAGE_DRIVER: 'local' }],
    ['http base url', { APP_BASE_URL: 'http://app.example.gr' }],
    ['http cors origin', { CORS_ORIGINS: 'https://a.gr,http://b.gr' }],
    ['shared-secret tokens', { AUTH_JWKS_URL: '', AUTH_JWT_SECRET: 'x'.repeat(40) }],
    ['resend without key', { RESEND_API_KEY: '' }],
    ['s3 without bucket', { S3_BUCKET: '' }],
  ])('refuses %s', (_n, over) => {
    expect(() => loadConfig({ ...base, ...over })).toThrow(/Invalid configuration/);
  });
});

describe('ResendMailer', () => {
  const mail = {
    to: 'a@b.gr',
    organizationName: 'Ελαιώνες <script>',
    inviterEmail: 'x@y.gr',
    role: 'viewer',
    acceptUrl: 'https://app.example.gr/invite?t=abc',
    expiresAt: new Date('2027-01-10T00:00:00Z'),
  };
  it('sends escaped Greek email through the API', async () => {
    const calls: any[] = [];
    const f = (async (url: string, init: any) => {
      calls.push({ url, init });
      return { ok: true } as Response;
    }) as unknown as typeof fetch;
    await new ResendMailer('re_key', 'AgroOS <n@x.gr>', f).sendInvitation(mail);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].init.headers.Authorization).toBe('Bearer re_key');
    const body = JSON.parse(calls[0].init.body);
    expect(body.to).toEqual(['a@b.gr']);
    expect(body.html).toContain('Ελαιώνες &lt;script&gt;');
    expect(body.html).not.toContain('<script>');
    expect(body.html).toContain(mail.acceptUrl);
  });
  it('throws when the provider rejects', async () => {
    const f = (async () => ({ ok: false, status: 422, text: async () => 'bad' }) as unknown as Response) as typeof fetch;
    await expect(new ResendMailer('k', 'f', f).sendInvitation(mail)).rejects.toThrow('422');
  });
});

describe('S3FileStorage', () => {
  it('writes once and reads back, and rejects bad keys', async () => {
    const sent: any[] = [];
    const client: any = {
      send: async (cmd: any) => {
        sent.push(cmd);
        if (cmd.constructor.name === 'GetObjectCommand') {
          return { Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } };
        }
        return {};
      },
    };
    const s = new S3FileStorage({ bucket: 'b', region: 'auto', accessKeyId: 'a', secretAccessKey: 's' }, client);
    await s.put('org/abc', Buffer.from('x'), 'image/jpeg');
    expect(sent[0].input.IfNoneMatch).toBe('*');
    expect((await s.get('org/abc')).length).toBe(3);
    await expect(s.get('../etc/passwd')).rejects.toThrow('Invalid storage key');
  });
});
