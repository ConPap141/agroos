import { Pool } from 'pg';
import { auth, makeUser, startApp, TEST_APP_URL, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}

const LON = 21.9;
const LAT = 37.05;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

describe('Digital Field Passport and sharing', () => {
  let t: TestContext;
  let owner: TestUser;
  let collaborator: TestUser; // member with the external collaborator role
  let employee: TestUser; // member without passport access
  let agronomist: TestUser; // not a member: receives a share
  let stranger: TestUser;
  let starterOwner: TestUser;
  let orgId: string;
  let parcelId: string;
  let otherParcelId: string;
  let shareId: string;
  const P = () => `/api/v1/organizations/${orgId}`;

  async function addMember(u: TestUser, role: string) {
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: u.email, role }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === u.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(u)).send({ token: new URL(link).hash.slice(7) }).expect(200);
  }

  beforeAll(async () => {
    t = await startApp();
    [owner, collaborator, employee, agronomist, stranger, starterOwner] = await Promise.all(
      ['pp-owner', 'pp-collab', 'pp-employee', 'pp-agro', 'pp-stranger', 'pp-starter'].map(makeUser),
    );
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Διαβατηρίου' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = $1`, [orgId]);
    await addMember(collaborator, 'external_collaborator');
    await addMember(employee, 'employee');

    const farmId = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας Πύλου' })).body.id;
    parcelId = (
      await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Πάνω χωράφι', code: 'PY-01', notes: 'Ιδιωτική σημείωση', geometry: square(LON, LAT) })
    ).body.id;
    otherParcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Άλλο', geometry: square(LON + 0.01, LAT) })).body.id;
    await t.http.post(`${P()}/parcels/${parcelId}/boundary-versions`).set(auth(owner)).send({ geometry: square(LON, LAT, 110), source: 'gps_survey', accuracyM: 2 }).expect(201);
    await t.http.post(`${P()}/parcels/${parcelId}/cadastral-references`).set(auth(owner)).send({ nationalRef: '240112345678', municipality: 'Πύλος' }).expect(201);

    const cat = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    const variety = cat.varieties.find((v: any) => v.varietyName === 'Κορωνέικη').id;
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: variety, startDate: '2015-02-01', cultivatedAreaM2: 8000, irrigationMethod: 'drip' }).expect(201);
    await t.http
      .post(`${P()}/parcels/${parcelId}/plants/bulk`)
      .set(auth(owner))
      .send({ mode: 'grid', rowSpacingM: 10, plantSpacingM: 10, marginM: 3, healthStatus: 'healthy' })
      .expect(200);
    const trees = (await t.http.get(`${P()}/plants?parcelId=${parcelId}&limit=5`).set(auth(owner))).body.items;
    await t.http.post(`${P()}/plants/${trees[0].id}/health-checks`).set(auth(owner)).send({ healthStatus: 'sick', recordedOn: '2026-06-01' }).expect(201);
    await t.http.post(`${P()}/plants/${trees[1].id}/health-checks`).set(auth(owner)).send({ healthStatus: 'attention', recordedOn: '2026-06-01' }).expect(201);
  });
  afterAll(() => t.close());

  it('assembles the passport from the live records', async () => {
    const res = await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(owner)).set('Accept-Encoding', 'gzip').expect(200);
    expect(res.headers['content-encoding']).toBe('gzip');
    const pp = res.body;
    expect(pp.sections).toEqual(['location', 'cadastre', 'notes', 'crops', 'trees', 'tree_positions', 'timeline', 'activities', 'production', 'costs', 'documents']);
    expect(pp.organization.name).toBe('Κτήμα Διαβατηρίου');
    expect(pp.parcel).toMatchObject({ name: 'Πάνω χωράφι', code: 'PY-01', farmName: 'Ελαιώνας Πύλου' });
    expect(pp.parcel.areaM2).toBeGreaterThan(11_000);
    expect(pp.notes).toBe('Ιδιωτική σημείωση');
    expect(pp.location.geometry.type).toBe('MultiPolygon');
    expect(pp.cadastre.references[0]).toMatchObject({ nationalRef: '240112345678', verificationStatus: 'unverified' });
    expect(pp.cadastre.boundary).toMatchObject({ version: 2, versionCount: 2, source: 'gps_survey', accuracyM: 2 });
    expect(pp.crops.current).toHaveLength(1);
    expect(pp.crops.current[0]).toMatchObject({ varietyName: 'Κορωνέικη', irrigationMethod: 'drip', cultivatedAreaM2: 8000 });

    const total = pp.trees.total;
    expect(total).toBeGreaterThan(50);
    expect(pp.trees.health).toMatchObject({ sick: 1, attention: 1, healthy: total - 2 });
    expect(pp.trees.varieties[0]).toMatchObject({ varietyName: 'Κορωνέικη', count: total });
    expect(pp.trees.lastHealthCheck).toBe('2026-06-01');
    expect(pp.treePositions.features).toHaveLength(total);

    const types = pp.timeline.items.map((i: any) => i.type);
    expect(types).toEqual(expect.arrayContaining(['parcel_created', 'boundary_created', 'boundary_changed', 'cadastre_linked', 'crop_started', 'trees_registered', 'trees_health_check']));
    const registered = pp.timeline.items.find((i: any) => i.type === 'trees_registered');
    expect(registered.data.count).toBe(total); // one line for the whole planting, not one per tree
    const checks = pp.timeline.items.find((i: any) => i.type === 'trees_health_check');
    expect(checks).toMatchObject({ day: '2026-06-01', data: { count: 2, health: { sick: 1, attention: 1 } } });
    const days = pp.timeline.items.map((i: any) => i.day);
    expect([...days].sort().reverse()).toEqual(days);
    // Same moment: the parcel comes before (below) its first boundary.
    expect(types.indexOf('parcel_created')).toBeGreaterThan(types.indexOf('boundary_created'));
  });

  it('shows members only the sections their role allows', async () => {
    const res = await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(collaborator)).expect(200);
    expect(res.body.sections).toEqual(['location', 'cadastre', 'notes', 'timeline']);
    expect(res.body.crops).toBeUndefined();
    expect(res.body.trees).toBeUndefined();
    expect(res.body.treePositions).toBeUndefined();
    const types = res.body.timeline.items.map((i: any) => i.type);
    expect(types.some((x: string) => x.startsWith('crop_') || x.startsWith('trees_'))).toBe(false);

    await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(employee)).expect(403);
    await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(stranger)).expect(404);
  });

  it('needs a plan with collaboration to share', async () => {
    const org = (await t.http.post('/api/v1/organizations').set(auth(starterOwner)).send({ name: 'Μικρό' })).body.id;
    const f = (await t.http.post(`/api/v1/organizations/${org}/farms`).set(auth(starterOwner)).send({ name: 'F' })).body.id;
    const p = (await t.http.post(`/api/v1/organizations/${org}/parcels`).set(auth(starterOwner)).send({ farmId: f, name: 'P', geometry: square(LON + 1, LAT) })).body.id;
    const res = await t.http.post(`/api/v1/organizations/${org}/parcels/${p}/shares`).set(auth(starterOwner)).send({ email: agronomist.email, sections: ['crops'] }).expect(403);
    expect(res.body).toMatchObject({ code: 'plan_feature', feature: 'collaboration' });
  });

  it('validates shares', async () => {
    const S = `${P()}/parcels/${parcelId}/shares`;
    await t.http.post(S).set(auth(owner)).send({ email: agronomist.email, sections: [] }).expect(400);
    await t.http.post(S).set(auth(owner)).send({ email: agronomist.email, sections: ['tree_positions'] }).expect(400);
    await t.http.post(S).set(auth(owner)).send({ email: agronomist.email, sections: ['crops'], expiresAt: '2001-01-01T00:00:00Z' }).expect(400);
    await t.http.post(S).set(auth(owner)).send({ email: agronomist.email, sections: ['secret_stuff'] }).expect(400);
    const member = await t.http.post(S).set(auth(owner)).send({ email: collaborator.email, sections: ['crops'] }).expect(409);
    expect(member.body.code).toBe('already_member');
    // Only roles with passport:share may share.
    await t.http.post(S).set(auth(collaborator)).send({ email: agronomist.email, sections: ['crops'] }).expect(403);
  });

  it('shares chosen sections with a person by email', async () => {
    const res = await t.http
      .post(`${P()}/parcels/${parcelId}/shares`)
      .set(auth(owner))
      .send({ email: agronomist.email.toUpperCase(), sections: ['location', 'crops', 'trees'], expiresAt: future(30), message: 'Για τη λίπανση' })
      .expect(201);
    shareId = res.body.id;
    expect(res.body).toMatchObject({ email: agronomist.email, status: 'active', viewCount: 0, sections: ['location', 'crops', 'trees'] });
    const mail = t.mailer.shares.find((m) => m.to === agronomist.email)!;
    expect(mail).toMatchObject({ parcelName: 'Πάνω χωράφι', organizationName: 'Κτήμα Διαβατηρίου', message: 'Για τη λίπανση' });
    expect(mail.viewUrl).toBe(`http://localhost:3000/shared/${shareId}`);

    const dup = await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: agronomist.email, sections: ['crops'] }).expect(409);
    expect(dup.body.code).toBe('already_shared');
  });

  it('lets the recipient see only the shared sections, read-only', async () => {
    const mine = await t.http.get('/api/v1/shared').set(auth(agronomist)).expect(200);
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ id: shareId, parcelName: 'Πάνω χωράφι', organizationName: 'Κτήμα Διαβατηρίου', sharedBy: owner.email });

    const res = await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(agronomist)).expect(200);
    expect(res.body.sections).toEqual(['location', 'crops', 'trees']);
    expect(res.body.share).toMatchObject({ id: shareId, message: 'Για τη λίπανση' });
    expect(res.body.location.geometry).toBeTruthy();
    expect(res.body.crops.current[0].notes).toBeNull();
    expect(res.body.trees.total).toBeGreaterThan(50);
    for (const withheld of ['notes', 'cadastre', 'treePositions', 'timeline']) expect(res.body[withheld]).toBeUndefined();

    // Not a member: nothing else in the organization is reachable.
    await t.http.get(`${P()}/parcels/${parcelId}`).set(auth(agronomist)).expect(404);
    await t.http.get(`${P()}/parcels/${otherParcelId}/passport`).set(auth(agronomist)).expect(404);
    await t.http.get(`${P()}/parcels/${parcelId}/plants`).set(auth(agronomist)).expect(404);
  });

  it('keeps shares private to their recipient', async () => {
    expect((await t.http.get('/api/v1/shared').set(auth(stranger)).expect(200)).body).toEqual([]);
    await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(stranger)).expect(404);
    await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(owner)).expect(404);
    await t.http.get(`${P()}/shares`).set(auth(collaborator)).expect(403);

    // Database level: without an organization in scope the app role sees no shares at all.
    const app = new Pool({ connectionString: TEST_APP_URL });
    try {
      const strangerId = (await t.owner.query('SELECT id FROM users WHERE email = $1', [stranger.email])).rows[0].id;
      const client = await app.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [strangerId]);
        expect((await client.query('SELECT * FROM passport_shares')).rowCount).toBe(0);
        expect((await client.query('SELECT * FROM app_open_share($1)', [shareId])).rowCount).toBe(0);
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    } finally {
      await app.end();
    }
  });

  it('counts views and records them in the audit log', async () => {
    const list = await t.http.get(`${P()}/shares?parcelId=${parcelId}`).set(auth(owner)).expect(200);
    const share = list.body.find((s: any) => s.id === shareId);
    expect(share.viewCount).toBe(1);
    expect(share.lastViewedAt).toBeTruthy();
    const audit = await t.http.get(`${P()}/audit-events?entityType=passport_share`).set(auth(owner)).expect(200);
    const actions = audit.body.items.map((e: any) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['created', 'viewed']));
  });

  it('changes the shared sections and expiry', async () => {
    const res = await t.http.patch(`${P()}/shares/${shareId}`).set(auth(owner)).send({ sections: ['location', 'trees', 'tree_positions'], expiresAt: null }).expect(200);
    expect(res.body).toMatchObject({ sections: ['location', 'trees', 'tree_positions'], expiresAt: null });
    const pp = await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(agronomist)).expect(200);
    expect(pp.body.crops).toBeUndefined();
    expect(pp.body.treePositions.features.length).toBe(pp.body.trees.total);
  });

  it('ends access when a share expires, and allows sharing again', async () => {
    await t.owner.query(`UPDATE passport_shares SET expires_at = now() - interval '1 minute' WHERE id = $1`, [shareId]);
    await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(agronomist)).expect(404);
    expect((await t.http.get('/api/v1/shared').set(auth(agronomist))).body).toEqual([]);
    const list = await t.http.get(`${P()}/shares?parcelId=${parcelId}`).set(auth(owner)).expect(200);
    expect(list.body.find((s: any) => s.id === shareId).status).toBe('expired');

    const again = await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: agronomist.email, sections: ['crops'] }).expect(201);
    expect(again.body.id).not.toBe(shareId);
    shareId = again.body.id;
    await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(agronomist)).expect(200);
  });

  it('revokes access immediately and keeps the record', async () => {
    const res = await t.http.post(`${P()}/shares/${shareId}/revoke`).set(auth(owner)).expect(200);
    expect(res.body.status).toBe('revoked');
    await t.http.post(`${P()}/shares/${shareId}/revoke`).set(auth(owner)).expect(200);
    await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(agronomist)).expect(404);
    await t.http.patch(`${P()}/shares/${shareId}`).set(auth(owner)).send({ sections: ['crops'] }).expect(409);
    const list = await t.http.get(`${P()}/shares?parcelId=${parcelId}`).set(auth(owner)).expect(200);
    expect(list.body.map((s: any) => s.status).sort()).toEqual(['expired', 'revoked']);
  });

  it('hides shares of archived parcels', async () => {
    const s = await t.http.post(`${P()}/parcels/${otherParcelId}/shares`).set(auth(owner)).send({ email: agronomist.email, sections: ['crops'] }).expect(201);
    await t.http.get(`/api/v1/shared/${s.body.id}/passport`).set(auth(agronomist)).expect(200);
    await t.http.patch(`${P()}/parcels/${otherParcelId}`).set(auth(owner)).send({ status: 'archived' }).expect(200);
    await t.http.get(`/api/v1/shared/${s.body.id}/passport`).set(auth(agronomist)).expect(404);
  });
});
