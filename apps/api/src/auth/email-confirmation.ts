import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/**
 * Invitations and shared passports are addressed to an email. Before the API acts on one, it
 * asks the identity provider whether the signed-in user actually confirmed that email. The
 * email inside the access token alone is not proof: with "Confirm email" switched off in
 * Supabase, anyone could sign up as someone else's address.
 */
export interface EmailConfirmation {
  /** True when the account behind `accessToken` has confirmed `email`. */
  isConfirmed(accessToken: string, email: string): Promise<boolean>;
}

export const EMAIL_CONFIRMATION = Symbol('EMAIL_CONFIRMATION');

/** Asks Supabase Auth (GET <issuer>/user). Positive answers are remembered for a few minutes. */
export class SupabaseEmailConfirmation implements EmailConfirmation {
  private readonly confirmed = new Map<string, number>();
  private static readonly TTL_MS = 5 * 60_000;
  private static readonly MAX_ENTRIES = 5000;

  constructor(
    private readonly userUrl: string,
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async isConfirmed(accessToken: string, email: string): Promise<boolean> {
    const key = createHash('sha256').update(`${accessToken}|${email}`).digest('hex');
    const until = this.confirmed.get(key);
    if (until !== undefined && until > Date.now()) return true;

    let res: Response;
    try {
      res = await this.fetchFn(this.userUrl, {
        headers: { apikey: this.apiKey, Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new ServiceUnavailableException({ message: 'Sign-in service unavailable', code: 'identity_unavailable' });
    }
    if (res.status === 401 || res.status === 403) return false;
    if (!res.ok) {
      throw new ServiceUnavailableException({ message: 'Sign-in service unavailable', code: 'identity_unavailable' });
    }
    const user = (await res.json().catch(() => ({}))) as { email?: unknown; email_confirmed_at?: unknown };
    const ok =
      typeof user.email === 'string' &&
      user.email.trim().toLowerCase() === email &&
      typeof user.email_confirmed_at === 'string' &&
      user.email_confirmed_at.length > 0;
    if (ok) {
      if (this.confirmed.size >= SupabaseEmailConfirmation.MAX_ENTRIES) this.confirmed.clear();
      this.confirmed.set(key, Date.now() + SupabaseEmailConfirmation.TTL_MS);
    }
    return ok;
  }
}

/**
 * Development without AUTH_API_KEY: trusts the token's email, as before. Refused in production
 * by the configuration check.
 */
export class TokenEmailConfirmation implements EmailConfirmation {
  private warned = false;

  async isConfirmed(): Promise<boolean> {
    if (!this.warned) {
      this.warned = true;
      new Logger('EmailConfirmation').warn('AUTH_API_KEY is not set: email confirmation is not checked (development only)');
    }
    return true;
  }
}
