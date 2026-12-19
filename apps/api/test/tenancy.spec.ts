import { auth, makeUser, setPlan, startApp, TestContext, TestUser, tokenFor, tokenFromMail } from './helpers';

describe('Authentication, organizations, members and invitations', () => {
  let t: TestContext;
  let alice: TestUser; // owner of org A
  let bob: TestUser; // owner of org B (another tenant)
  let carol: TestUser; // invited into org A
  let dave: TestUser; // outsider
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    t = await startApp();
    [alice, bob, carol, dave] = await Promise.all(['t-alice', 't-bob', 't-carol', 't-dave'].map(makeUser));
  });
  afterAll(() => t.close());

  describe('authentication', () => {
    it('health check is public', async () => {
      await t.http.get('/api/v1/health').expect(200, { status: 'ok', database: 'ok' });
    });

    it('rejects missing, forged, expired and wrong-issuer tokens', async () => {
      await t.http.get('/api/v1/me').expect(401);
      const forged = await tokenFor('x', 'x@example.test', { secret: 'a-different-secret-that-is-long-enough-000' });
      await t.http.get('/api/v1/me').set('Authorization', `Bearer ${forged}`).expect(401);
      const expired = await tokenFor('x', 'x@example.test', { expiresIn: '-1m' });
      await t.http.get('/api/v1/me').set('Authorization', `Bearer ${expired}`).expect(401);
      const wrongIssuer = await tokenFor('x', 'x@example.test', { issuer: 'https://evil.example/auth/v1' });
      await t.http.get('/api/v1/me').set('Authorization', `Bearer ${wrongIssuer}`).expect(401);
    });

    it('creates the user profile on first sign-in and lets it be updated', async () => {
      const me = await t.http.get('/api/v1/me').set(auth(alice)).expect(200);
      expect(me.body).toMatchObject({ email: alice.email, locale: 'el', areaUnit: 'stremma', mfa: false });

      const updated = await t.http
        .patch('/api/v1/me')
        .set(auth(alice))
        .send({ fullName: 'Alice Papadopoulou', areaUnit: 'ha' })
        .expect(200);
      expect(updated.body).toMatchObject({ fullName: 'Alice Papadopoulou', areaUnit: 'ha' });

      await t.http.patch('/api/v1/me').set(auth(alice)).send({ areaUnit: 'acre' }).expect(400);
    });
  });

  describe('organizations', () => {
    it('creates an organization with the caller as owner on the default plan', async () => {
      const res = await t.http
        .post('/api/v1/organizations')
        .set(auth(alice))
        .send({ name: 'Ελαιώνες Κρήτης' })
        .expect(201);
      orgA = res.body.id;
      expect(res.body).toMatchObject({ name: 'Ελαιώνες Κρήτης', countryCode: 'GR', defaultCurrency: 'EUR', myRole: 'owner' });

      const ent = await t.http.get(`/api/v1/organizations/${orgA}/entitlements`).set(auth(alice)).expect(200);
      expect(ent.body).toMatchObject({ plan: 'starter', limits: { max_members: 1 } });

      orgB = (await t.http.post('/api/v1/organizations').set(auth(bob)).send({ name: 'Bob Farms' }).expect(201)).body.id;
    });

    it('validates input', async () => {
      await t.http.post('/api/v1/organizations').set(auth(alice)).send({ name: 'x' }).expect(400);
      await t.http.post('/api/v1/organizations').set(auth(alice)).send({ name: 'Valid', extra: 1 }).expect(400);
    });

    it('lists only organizations the caller belongs to', async () => {
      const a = await t.http.get('/api/v1/organizations').set(auth(alice)).expect(200);
      expect(a.body.map((o: any) => o.id)).toEqual([orgA]);
      const d = await t.http.get('/api/v1/organizations').set(auth(dave)).expect(200);
      expect(d.body).toEqual([]);
    });
  });

  describe('tenant isolation', () => {
    it("hides another tenant's organization behind 404 on every route", async () => {
      const b = auth(bob);
      await t.http.get(`/api/v1/organizations/${orgA}`).set(b).expect(404);
      await t.http.patch(`/api/v1/organizations/${orgA}`).set(b).send({ name: 'Hijacked' }).expect(404);
      await t.http.get(`/api/v1/organizations/${orgA}/members`).set(b).expect(404);
      await t.http.get(`/api/v1/organizations/${orgA}/entitlements`).set(b).expect(404);
      await t.http.get(`/api/v1/organizations/${orgA}/audit-events`).set(b).expect(404);
      await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(b).send({ email: 'x@example.test', role: 'farmer' }).expect(404);
    });

    it('returns the same 404 for organizations that do not exist', async () => {
      await t.http.get('/api/v1/organizations/00000000-0000-0000-0000-000000000000').set(auth(bob)).expect(404);
      await t.http.get('/api/v1/organizations/not-a-uuid').set(auth(bob)).expect(404);
    });

    it("cannot act on another tenant's membership through its own organization", async () => {
      const members = await t.http.get(`/api/v1/organizations/${orgA}/members`).set(auth(alice)).expect(200);
      const aliceMembership = members.body[0].id;
      await t.http
        .patch(`/api/v1/organizations/${orgB}/members/${aliceMembership}`)
        .set(auth(bob))
        .send({ role: 'read_only' })
        .expect(404);
      await t.http.delete(`/api/v1/organizations/${orgB}/members/${aliceMembership}`).set(auth(bob)).expect(404);
    });
  });

  describe('subscription entitlements', () => {
    it('blocks invitations beyond the plan member limit', async () => {
      const res = await t.http
        .post(`/api/v1/organizations/${orgA}/invitations`)
        .set(auth(alice))
        .send({ email: carol.email, role: 'farmer' })
        .expect(403);
      expect(res.body.code).toBe('plan_limit');
      await setPlan(t.owner, orgA, 'business');
    });
  });

  describe('invitations', () => {
    let carolMembershipId: string;

    it('invites, and only the addressed email can accept', async () => {
      const inv = await t.http
        .post(`/api/v1/organizations/${orgA}/invitations`)
        .set(auth(alice))
        .send({ email: carol.email.toUpperCase(), role: 'farmer' })
        .expect(201);
      expect(inv.body).toMatchObject({ email: carol.email, role: 'farmer', expired: false });
      expect(JSON.stringify(inv.body)).not.toMatch(/token/i);

      const token = tokenFromMail(t.mailer, carol.email);
      await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(auth(alice)).send({ email: carol.email, role: 'farmer' }).expect(409);

      const wrong = await t.http.post('/api/v1/invitations/accept').set(auth(dave)).send({ token }).expect(403);
      expect(wrong.body.code).toBe('invitation_email_mismatch');

      const ok = await t.http.post('/api/v1/invitations/accept').set(auth(carol)).send({ token }).expect(200);
      expect(ok.body).toMatchObject({ organizationId: orgA, role: 'farmer' });
      carolMembershipId = ok.body.membershipId;

      await t.http.post('/api/v1/invitations/accept').set(auth(carol)).send({ token }).expect(410);
      await t.http.get(`/api/v1/organizations/${orgA}`).set(auth(carol)).expect(200);
    });

    it('rejects unknown and expired invitation tokens', async () => {
      await t.http.post('/api/v1/invitations/accept').set(auth(dave)).send({ token: 'x'.repeat(43) }).expect(404);

      await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(auth(alice)).send({ email: dave.email, role: 'read_only' }).expect(201);
      const token = tokenFromMail(t.mailer, dave.email);
      await t.owner.query(`UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE email = $1`, [dave.email]);
      const res = await t.http.post('/api/v1/invitations/accept').set(auth(dave)).send({ token }).expect(410);
      expect(res.body.code).toBe('invitation_expired');
    });

    it('enforces role permissions', async () => {
      const c = auth(carol);
      // Farmer: can read members, cannot manage them, cannot edit org settings, cannot read audit.
      await t.http.get(`/api/v1/organizations/${orgA}/members`).set(c).expect(200);
      const denied = await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(c).send({ email: 'e@example.test', role: 'farmer' }).expect(403);
      expect(denied.body.missing).toEqual(['members:manage']);
      await t.http.patch(`/api/v1/organizations/${orgA}`).set(c).send({ name: 'Renamed' }).expect(403);
      await t.http.get(`/api/v1/organizations/${orgA}/audit-events`).set(c).expect(403);
    });

    it('protects owners: only owners manage owners, and the last owner stays', async () => {
      // Promote carol to farm manager (members:manage but not owner).
      await t.http.patch(`/api/v1/organizations/${orgA}/members/${carolMembershipId}`).set(auth(alice)).send({ role: 'farm_manager' }).expect(200);
      const members = await t.http.get(`/api/v1/organizations/${orgA}/members`).set(auth(carol)).expect(200);
      const aliceMembership = members.body.find((m: any) => m.email === alice.email).id;

      const r1 = await t.http.patch(`/api/v1/organizations/${orgA}/members/${aliceMembership}`).set(auth(carol)).send({ role: 'read_only' }).expect(403);
      expect(r1.body.code).toBe('owner_required');
      await t.http.patch(`/api/v1/organizations/${orgA}/members/${carolMembershipId}`).set(auth(carol)).send({ role: 'owner' }).expect(403);
      await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(auth(carol)).send({ email: 'o@example.test', role: 'owner' }).expect(403);
      // A farm manager cannot cancel an owner's invitation for a new owner either.
      const ownerInvite = await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(auth(alice)).send({ email: 'o2@example.test', role: 'owner' }).expect(201);
      const r0 = await t.http.delete(`/api/v1/organizations/${orgA}/invitations/${ownerInvite.body.id}`).set(auth(carol)).expect(403);
      expect(r0.body.code).toBe('owner_required');
      await t.http.delete(`/api/v1/organizations/${orgA}/invitations/${ownerInvite.body.id}`).set(auth(alice)).expect(204);

      const r2 = await t.http.patch(`/api/v1/organizations/${orgA}/members/${aliceMembership}`).set(auth(alice)).send({ role: 'farmer' }).expect(409);
      expect(r2.body.code).toBe('last_owner');
      await t.http.delete(`/api/v1/organizations/${orgA}/members/${aliceMembership}`).set(auth(alice)).expect(409);
    });

    it('revocation removes access on the next request', async () => {
      await t.http.delete(`/api/v1/organizations/${orgA}/members/${carolMembershipId}`).set(auth(alice)).expect(204);
      await t.http.get(`/api/v1/organizations/${orgA}`).set(auth(carol)).expect(404);
      const list = await t.http.get('/api/v1/organizations').set(auth(carol)).expect(200);
      expect(list.body).toEqual([]);
    });

    it('re-inviting a revoked member reactivates the same membership', async () => {
      await t.http.post(`/api/v1/organizations/${orgA}/invitations`).set(auth(alice)).send({ email: carol.email, role: 'agronomist' }).expect(201);
      const ok = await t.http.post('/api/v1/invitations/accept').set(auth(carol)).send({ token: tokenFromMail(t.mailer, carol.email) }).expect(200);
      expect(ok.body).toMatchObject({ membershipId: carolMembershipId, role: 'agronomist' });
    });
  });

  describe('audit log', () => {
    it('records changes, without secrets, visible only inside the tenant', async () => {
      const res = await t.http.get(`/api/v1/organizations/${orgA}/audit-events?limit=100`).set(auth(alice)).expect(200);
      const actions = res.body.items.map((e: any) => `${e.entityType}.${e.action}`);
      expect(actions).toEqual(
        expect.arrayContaining([
          'organization.created',
          'membership.created',
          'invitation.created',
          'invitation.accepted',
          'membership.updated',
          'membership.revoked',
          'membership.reactivated',
        ]),
      );
      expect(JSON.stringify(res.body)).not.toMatch(/token/i);

      const page = await t.http.get(`/api/v1/organizations/${orgA}/audit-events?limit=2`).set(auth(alice)).expect(200);
      expect(page.body.items).toHaveLength(2);
      const next = await t.http
        .get(`/api/v1/organizations/${orgA}/audit-events?limit=2&cursor=${page.body.nextCursor}`)
        .set(auth(alice))
        .expect(200);
      expect(next.body.items[0].id).not.toBe(page.body.items[1].id);

      const b = await t.http.get(`/api/v1/organizations/${orgB}/audit-events`).set(auth(bob)).expect(200);
      expect(b.body.items.every((e: any) => !JSON.stringify(e).includes(orgA))).toBe(true);
    });
  });
});
