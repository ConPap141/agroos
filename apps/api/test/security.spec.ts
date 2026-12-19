import { SupabaseEmailConfirmation } from '../src/auth/email-confirmation';
import { auth, makeUser, startApp, TestContext, TestUser, tokenFor, tokenFromMail } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}

describe('Security: two-step sign-in and confirmed emails', () => {
  let t: TestContext;
  beforeAll(async () => {
    t = await startApp();
  });
  afterAll(() => t.close());

  describe('two-step verification is enforced by the API', () => {
    const sub = 'auth-sec-mfa';
    const email = 'sec-mfa@example.test';
    let aal1: TestUser, aal2: TestUser;

    beforeAll(async () => {
      aal1 = { email, token: await tokenFor(sub, email, { aal: 'aal1' }) };
      aal2 = { email, token: await tokenFor(sub, email, { aal: 'aal2' }) };
    });

    it('works with a password-only sign-in until two-step is turned on', async () => {
      const me = await t.http.get('/api/v1/me').set(auth(aal1)).expect(200);
      expect(me.body.mfaEnabled).toBe(false);
    });

    it('needs a two-step sign-in to turn it on', async () => {
      const res = await t.http.post('/api/v1/me/mfa').set(auth(aal1)).expect(403);
      expect(res.body.code).toBe('mfa_required');
      await t.http.post('/api/v1/me/mfa').set(auth(aal2)).expect(204);
    });

    it('then refuses password-only sign-ins on every route', async () => {
      for (const [method, path] of [
        ['get', '/api/v1/me'],
        ['get', '/api/v1/organizations'],
        ['post', '/api/v1/organizations'],
        ['get', '/api/v1/shared'],
        ['delete', '/api/v1/me/mfa'],
      ] as const) {
        const res = await t.http[method](path).set(auth(aal1)).send({ name: 'Κτήμα' }).expect(401);
        expect(res.body.code).toBe('mfa_required');
      }
      const me = await t.http.get('/api/v1/me').set(auth(aal2)).expect(200);
      expect(me.body).toMatchObject({ mfa: true, mfaEnabled: true });
    });

    it('can be turned off only with a two-step sign-in', async () => {
      await t.http.delete('/api/v1/me/mfa').set(auth(aal2)).expect(204);
      const me = await t.http.get('/api/v1/me').set(auth(aal1)).expect(200);
      expect(me.body.mfaEnabled).toBe(false);
    });
  });

  describe('invitations and shared passports need a confirmed email', () => {
    let owner: TestUser, invitee: TestUser, recipient: TestUser;
    let orgId: string, parcelId: string, shareId: string;

    beforeAll(async () => {
      [owner, invitee, recipient] = await Promise.all(['sec-owner', 'sec-invitee', 'sec-recipient'].map(makeUser));
      orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Ασφαλείας' }).expect(201)).body.id;
      await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = $1`, [orgId]);
      const farm = (await t.http.post(`/api/v1/organizations/${orgId}/farms`).set(auth(owner)).send({ name: 'Φάρμα' }).expect(201)).body.id;
      parcelId = (
        await t.http.post(`/api/v1/organizations/${orgId}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Χωράφι', geometry: square(22.5, 37.5) }).expect(201)
      ).body.id;
      shareId = (
        await t.http.post(`/api/v1/organizations/${orgId}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: recipient.email, sections: ['location'] }).expect(201)
      ).body.id;
    });
    afterEach(() => t.emails.unconfirmed.clear());

    it('refuses to accept an invitation until the email is confirmed', async () => {
      await t.http.post(`/api/v1/organizations/${orgId}/invitations`).set(auth(owner)).send({ email: invitee.email, role: 'farmer' }).expect(201);
      const token = tokenFromMail(t.mailer, invitee.email);

      t.emails.unconfirmed.add(invitee.email);
      const res = await t.http.post('/api/v1/invitations/accept').set(auth(invitee)).send({ token }).expect(403);
      expect(res.body.code).toBe('email_unconfirmed');
      await t.http.get(`/api/v1/organizations/${orgId}`).set(auth(invitee)).expect(404);

      t.emails.unconfirmed.delete(invitee.email);
      await t.http.post('/api/v1/invitations/accept').set(auth(invitee)).send({ token }).expect(200);
      await t.http.get(`/api/v1/organizations/${orgId}`).set(auth(invitee)).expect(200);
    });

    it('hides shared passports until the email is confirmed', async () => {
      t.emails.unconfirmed.add(recipient.email);
      for (const path of ['/api/v1/shared', `/api/v1/shared/${shareId}/passport`, `/api/v1/shared/${shareId}/passport.pdf`]) {
        const res = await t.http.get(path).set(auth(recipient)).expect(403);
        expect(res.body.code).toBe('email_unconfirmed');
      }

      t.emails.unconfirmed.delete(recipient.email);
      const list = await t.http.get('/api/v1/shared').set(auth(recipient)).expect(200);
      expect(list.body.map((s: any) => s.id)).toEqual([shareId]);
      await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(recipient)).expect(200);
    });
  });
});

describe('SupabaseEmailConfirmation', () => {
  const reply = (status: number, body: unknown) =>
    jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

  it('asks Supabase with the publishable key and the user token', async () => {
    const fetchFn = reply(200, { email: 'A@b.gr', email_confirmed_at: '2026-01-01T00:00:00Z' });
    const check = new SupabaseEmailConfirmation('https://x.supabase.co/auth/v1/user', 'sb_publishable_k', fetchFn as any);
    expect(await check.isConfirmed('tok', 'a@b.gr')).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith('https://x.supabase.co/auth/v1/user', expect.objectContaining({ headers: { apikey: 'sb_publishable_k', Authorization: 'Bearer tok' } }));
  });

  it('remembers a confirmed email for a few minutes', async () => {
    const fetchFn = reply(200, { email: 'a@b.gr', email_confirmed_at: '2026-01-01T00:00:00Z' });
    const check = new SupabaseEmailConfirmation('u', 'k', fetchFn as any);
    await check.isConfirmed('tok', 'a@b.gr');
    await check.isConfirmed('tok', 'a@b.gr');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unconfirmed email', 200, { email: 'a@b.gr', email_confirmed_at: null }],
    ['a different email', 200, { email: 'other@b.gr', email_confirmed_at: '2026-01-01T00:00:00Z' }],
    ['a rejected token', 401, { msg: 'invalid' }],
  ])('says no for %s', async (_n, status, body) => {
    const check = new SupabaseEmailConfirmation('u', 'k', reply(status, body) as any);
    expect(await check.isConfirmed('tok', 'a@b.gr')).toBe(false);
  });

  it('fails closed when Supabase cannot answer', async () => {
    const down = new SupabaseEmailConfirmation('u', 'k', reply(500, {}) as any);
    await expect(down.isConfirmed('tok', 'a@b.gr')).rejects.toMatchObject({ status: 503 });
    const offline = new SupabaseEmailConfirmation('u', 'k', jest.fn(async () => { throw new Error('offline'); }) as any);
    await expect(offline.isConfirmed('tok', 'a@b.gr')).rejects.toMatchObject({ status: 503 });
  });
});
