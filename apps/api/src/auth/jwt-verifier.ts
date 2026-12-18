import { Inject, Injectable } from '@nestjs/common';
import { createRemoteJWKSet, jwtVerify, JWTPayload, JWTVerifyGetKey } from 'jose';
import { APP_CONFIG, AppConfig } from '../config/config';

export interface VerifiedIdentity {
  sub: string;
  email: string;
  aal: string;
}

/**
 * Verifies access tokens issued by the identity provider (Supabase Auth).
 * Supports asymmetric keys via JWKS (current Supabase default) and the legacy
 * shared HS256 secret. Issuer, audience and expiry are always checked.
 */
@Injectable()
export class JwtVerifier {
  private readonly jwks?: JWTVerifyGetKey;
  private readonly secret?: Uint8Array;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    if (config.AUTH_JWKS_URL) this.jwks = createRemoteJWKSet(new URL(config.AUTH_JWKS_URL));
    if (config.AUTH_JWT_SECRET) this.secret = new TextEncoder().encode(config.AUTH_JWT_SECRET);
  }

  async verify(token: string): Promise<VerifiedIdentity> {
    const options = {
      issuer: this.config.AUTH_ISSUER,
      audience: this.config.AUTH_AUDIENCE,
      clockTolerance: 5,
    };
    let payload: JWTPayload;
    if (this.jwks) {
      ({ payload } = await jwtVerify(token, this.jwks, { ...options, algorithms: ['RS256', 'ES256'] }));
    } else {
      ({ payload } = await jwtVerify(token, this.secret!, { ...options, algorithms: ['HS256'] }));
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!payload.sub || !email) throw new Error('Token is missing subject or email');
    const aal = typeof payload.aal === 'string' ? payload.aal : 'aal1';
    return { sub: payload.sub, email, aal };
  }
}
