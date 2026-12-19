import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

/** Square of `side` m with its south-west corner at lon/lat. */
function square(lon: number, lat: number, side = 100) {
  const phi = (lat * Math.PI) / 180;
  const dLat = side / (111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi));
  const dLon = side / (111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi));
  return {
    geometry: { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] },
    dLon,
    dLat,
  };
}

const LON = 22.4;
const LAT = 37.2;

describe('Tree and plant registry', () => {
  let t: TestContext;
  let owner: TestUser;
  let viewer: TestUser;
  let other: TestUser;
  let orgId: string;
  let otherOrg: string;
  let parcelId: string;
  let farmId: string;
  let firstPlant: any;
  const sq = square(LON, LAT, 100);
  const center = { lon: LON + sq.dLon / 2, lat: LAT + sq.dLat / 2 };
  const P = () => `/api/v1/organizations/${orgId}`;

  beforeAll(async () => {
    t = await startApp();
    [owner, viewer, other] = await Promise.all(['p-owner', 'p-viewer', 'p-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Olive Grove' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Starter Farm' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = $1`, [orgId]);
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: viewer.email, role: 'read_only' }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === viewer.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(viewer)).send({ token: new URL(link).hash.slice(7) }).expect(200);

    farmId = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    parcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Κάτω ελιές', geometry: sq.geometry })).body.id;
    const cat = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    const koroneiki = cat.varieties.find((v: any) => v.varietyName === 'Κορωνέικη').id;
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: koroneiki, startDate: '2010-01-01', cultivatedAreaM2: 9000 }).expect(201);
  });
  afterAll(() => t.close());

  it('requires a plan with the tree inventory feature', async () => {
    const f = (await t.http.post(`/api/v1/organizations/${otherOrg}/farms`).set(auth(other)).send({ name: 'F' })).body.id;
    const p = (await t.http.post(`/api/v1/organizations/${otherOrg}/parcels`).set(auth(other)).send({ farmId: f, name: 'P', geometry: square(LON + 1, LAT).geometry })).body.id;
    const res = await t.http.post(`/api/v1/organizations/${otherOrg}/parcels/${p}/plants`).set(auth(other)).send({ lon: LON + 1.0001, lat: LAT + 0.0001 }).expect(403);
    expect(res.body).toMatchObject({ code: 'plan_feature', feature: 'tree_inventory' });
  });

  it('registers a tree with a code, a QR token and the parcel crop', async () => {
    const res = await t.http.post(`${P()}/parcels/${parcelId}/plants`).set(auth(owner)).send({ ...center, source: 'gps', accuracyM: 3.5, plantingDate: '2010-03-01' }).expect(201);
    firstPlant = res.body;
    expect(res.body).toMatchObject({
      code: 'T-000001',
      locationSource: 'gps',
      locationAccuracyM: 3.5,
      healthStatus: 'unknown',
      plantingDate: '2010-03-01',
      variety: { varietyName: 'Κορωνέικη' },
      reviewStatus: 'confirmed',
    });
    expect(res.body.qrToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.body.cropSeasonId).toBeTruthy();
    expect(res.body.lon).toBeCloseTo(center.lon, 7);
  });

  it('rejects trees outside the parcel, allowing for GPS error', async () => {
    const far = await t.http.post(`${P()}/parcels/${parcelId}/plants`).set(auth(owner)).send({ lon: LON - 0.002, lat: LAT }).expect(422);
    expect(far.body.code).toBe('plant_outside_parcel');
    // ~9 m west of the boundary: within the 15 m tolerance.
    await t.http.post(`${P()}/parcels/${parcelId}/plants`).set(auth(owner)).send({ lon: LON - 0.0001, lat: center.lat }).expect(201);
  });

  let gridCount = 0;
  it('previews a planting grid without saving it', async () => {
    const res = await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 7, plantSpacingM: 7, marginM: 1, dryRun: true }).expect(200);
    expect(res.body.dryRun).toBe(true);
    gridCount = res.body.count;
    expect(gridCount).toBeGreaterThanOrEqual(169);
    expect(gridCount).toBeLessThanOrEqual(225);
    expect(res.body.points).toHaveLength(gridCount);
    for (const [lon, lat] of res.body.points) {
      expect(lon).toBeGreaterThan(LON);
      expect(lon).toBeLessThan(LON + sq.dLon);
      expect(lat).toBeGreaterThan(LAT);
      expect(lat).toBeLessThan(LAT + sq.dLat);
    }
    const list = await t.http.get(`${P()}/plants?parcelId=${parcelId}`).set(auth(owner)).expect(200);
    expect(list.body.total).toBe(2);
  });

  it('creates the grid, and rotated grids keep a similar count', async () => {
    const rotated = await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 7, plantSpacingM: 7, angleDeg: 30, dryRun: true }).expect(200);
    expect(Math.abs(rotated.body.count - gridCount) / gridCount).toBeLessThan(0.15);

    const res = await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 7, plantSpacingM: 7, marginM: 1, healthStatus: 'healthy' }).expect(200);
    expect(res.body).toEqual({ dryRun: false, count: gridCount });
    const list = await t.http.get(`${P()}/plants?parcelId=${parcelId}&limit=5`).set(auth(owner)).expect(200);
    expect(list.body.total).toBe(2 + gridCount);
    expect(list.body.healthCounts).toMatchObject({ healthy: gridCount, unknown: 2 });
    expect(list.body.items.map((p: any) => p.code)).toEqual(['T-000001', 'T-000002', 'T-000003', 'T-000004', 'T-000005']);

    const tooDense = await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 0.3, plantSpacingM: 0.3, dryRun: true }).expect(422);
    expect(tooDense.body.code).toBe('too_many_plants');
  });

  it('imports coordinates, with optional own codes', async () => {
    const pts = [
      { lon: center.lon + 0.0001, lat: center.lat, code: 'A-01' },
      { lon: center.lon + 0.0002, lat: center.lat, code: 'A-02' },
      { lon: center.lon + 0.0003, lat: center.lat },
    ];
    const res = await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'points', points: pts }).expect(200);
    expect(res.body.count).toBe(3);
    await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'points', points: [{ lon: center.lon, lat: center.lat, code: 'A-01' }] }).expect(409);
    const out = await t.http
      .post(`${P()}/parcels/${parcelId}/plants/bulk`)
      .set(auth(owner))
      .send({ mode: 'points', points: [{ lon: center.lon, lat: center.lat }, { lon: LON + 1, lat: LAT }] })
      .expect(422);
    expect(out.body.positions).toEqual([2]);
  });

  it('serves map points by viewport and health', async () => {
    const all = await t.http.get(`${P()}/plants/geojson?bbox=${LON - 0.01},${LAT - 0.01},${LON + 0.01},${LAT + 0.01}`).set(auth(viewer)).expect(200);
    expect(all.body.features.length).toBe(2 + gridCount + 3);
    expect(all.body.truncated).toBe(false);
    expect(all.body.features[0]).toMatchObject({ type: 'Feature', geometry: { type: 'Point' } });
    const half = await t.http.get(`${P()}/plants/geojson?bbox=${LON - 0.01},${LAT - 0.01},${center.lon},${LAT + 0.01}`).set(auth(viewer)).expect(200);
    expect(half.body.features.length).toBeLessThan(all.body.features.length);
    const unknown = await t.http.get(`${P()}/plants/geojson?health=unknown`).set(auth(viewer)).expect(200);
    expect(unknown.body.features.every((f: any) => f.properties.health === 'unknown')).toBe(true);
  });

  it('records health checks as history; a back-dated check does not replace a newer one', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const a = await t.http.post(`${P()}/plants/${firstPlant.id}/health-checks`).set(auth(owner)).send({ healthStatus: 'attention', note: 'Κηλίδες στα φύλλα', recordedOn: today }).expect(201);
    expect(a.body.healthStatus).toBe('attention');
    const b = await t.http.post(`${P()}/plants/${firstPlant.id}/health-checks`).set(auth(owner)).send({ healthStatus: 'healthy', recordedOn: '2020-05-01' }).expect(201);
    expect(b.body.healthStatus).toBe('attention');
    const detail = await t.http.get(`${P()}/plants/${firstPlant.id}`).set(auth(viewer)).expect(200);
    // Newest first by date: today's check, today's registration, then the back-dated 2020 check.
    expect(detail.body.events.map((e: any) => [e.type, e.healthStatus])).toEqual([['health_check', 'attention'], ['registered', 'unknown'], ['health_check', 'healthy']]);
    expect(detail.body.events[0]).toMatchObject({ healthStatus: 'attention', note: 'Κηλίδες στα φύλλα', recordedOn: today });
  });

  it('moves a tree within its parcel and records where it was', async () => {
    const to = { lon: center.lon - 0.0001, lat: center.lat - 0.0001 };
    await t.http.patch(`${P()}/plants/${firstPlant.id}`).set(auth(owner)).send({ ...to, source: 'gps', accuracyM: 2 }).expect(200);
    await t.http.patch(`${P()}/plants/${firstPlant.id}`).set(auth(owner)).send({ lon: LON + 1, lat: LAT }).expect(422);
    await t.http.patch(`${P()}/plants/${firstPlant.id}`).set(auth(owner)).send({ lon: LON }).expect(400);
    const d = await t.http.get(`${P()}/plants/${firstPlant.id}`).set(auth(owner)).expect(200);
    expect(d.body.events[0]).toMatchObject({ type: 'moved', data: { from: [firstPlant.lon, firstPlant.lat] } });
  });

  it('refuses to move a locked tree until it is unlocked, and records the lock', async () => {
    const url = `${P()}/plants/${firstPlant.id}`;
    const to = { lon: center.lon + 0.0001, lat: center.lat + 0.0001 };
    const locked = await t.http.patch(url).set(auth(owner)).send({ locationLocked: true }).expect(200);
    expect(locked.body.locationLocked).toBe(true);
    const refused = await t.http.patch(url).set(auth(owner)).send(to).expect(409);
    expect(refused.body.code).toBe('plant_locked');
    // Other details can still change while locked.
    await t.http.patch(url).set(auth(owner)).send({ notes: 'Κλειδωμένο' }).expect(200);
    // Unlocking and moving in one request is allowed.
    const moved = await t.http.patch(url).set(auth(owner)).send({ ...to, locationLocked: false }).expect(200);
    expect(moved.body.locationLocked).toBe(false);
    expect(moved.body.lon).toBeCloseTo(to.lon, 6);

    const all = await t.http.post(`${P()}/parcels/${parcelId}/plants/lock`).set(auth(owner)).send({ locked: true }).expect(200);
    expect(all.body.count).toBeGreaterThan(0);
    const again = await t.http.post(`${P()}/parcels/${parcelId}/plants/lock`).set(auth(owner)).send({ locked: true }).expect(200);
    expect(again.body.count).toBe(0);
    const map = await t.http.get(`${P()}/plants/geojson?parcelId=${parcelId}`).set(auth(owner)).expect(200);
    expect(map.body.features.every((f: any) => f.properties.locked === true)).toBe(true);
    await t.http.patch(url).set(auth(owner)).send(to).expect(409);
    const d = await t.http.get(url).set(auth(owner)).expect(200);
    expect(d.body.events[0]).toMatchObject({ type: 'updated', data: { fields: ['locationLocked'], locationLocked: true } });

    await t.http.post(`${P()}/parcels/${parcelId}/plants/lock`).set(auth(owner)).send({ locked: false }).expect(200);
  });

  it('never deletes a parcel that has trees on it', async () => {
    const r = await t.http.delete(`${P()}/parcels/${parcelId}`).set(auth(owner)).expect(409);
    expect(r.body.code).toBe('parcel_not_empty');
    await t.http.get(`${P()}/parcels/${parcelId}`).set(auth(owner)).expect(200);
    const d = await t.http.get(`${P()}/plants/${firstPlant.id}`).set(auth(owner)).expect(200);
    expect(d.body.status).toBe('active');
  });

  it('groups trees', async () => {
    const list = await t.http.get(`${P()}/plants?parcelId=${parcelId}&limit=3`).set(auth(owner)).expect(200);
    const ids = list.body.items.map((p: any) => p.id);
    const g = await t.http.post(`${P()}/plant-groups`).set(auth(owner)).send({ name: 'Σειρά 1', parcelId, plantIds: ids }).expect(201);
    await t.http.post(`${P()}/plant-groups`).set(auth(owner)).send({ name: 'σειρά 1', parcelId }).expect(409);
    const groups = await t.http.get(`${P()}/plant-groups?parcelId=${parcelId}`).set(auth(viewer)).expect(200);
    expect(groups.body).toEqual([expect.objectContaining({ name: 'Σειρά 1', plants: 3 })]);
    await t.http.patch(`${P()}/plant-groups/${g.body.id}/members`).set(auth(owner)).send({ remove: [ids[2]] }).expect(200);
    const inGroup = await t.http.get(`${P()}/plants?groupId=${g.body.id}`).set(auth(owner)).expect(200);
    expect(inGroup.body.total).toBe(2);
    const detail = await t.http.get(`${P()}/plants/${ids[0]}`).set(auth(owner)).expect(200);
    expect(detail.body.groups).toEqual([{ id: g.body.id, name: 'Σειρά 1' }]);
  });

  it('removes a dead tree but keeps it on record', async () => {
    const r = await t.http.post(`${P()}/plants/${firstPlant.id}/remove`).set(auth(owner)).send({ removedOn: '2026-11-01', reason: 'Ξεράθηκε', dead: true }).expect(200);
    expect(r.body).toMatchObject({ status: 'removed', healthStatus: 'dead', removedOn: '2026-11-01' });
    await t.http.post(`${P()}/plants/${firstPlant.id}/remove`).set(auth(owner)).send({ removedOn: '2026-11-02' }).expect(409);
    const active = await t.http.get(`${P()}/plants?q=T-000001`).set(auth(owner)).expect(200);
    expect(active.body.total).toBe(0);
    const removed = await t.http.get(`${P()}/plants?q=T-000001&status=removed`).set(auth(owner)).expect(200);
    expect(removed.body.total).toBe(1);
  });

  it('resolves QR labels only for members of the organization', async () => {
    const res = await t.http.get(`/api/v1/qr/${firstPlant.qrToken}`).set(auth(viewer)).expect(200);
    expect(res.body).toEqual({ organizationId: orgId, plantId: firstPlant.id });
    await t.http.get(`/api/v1/qr/${firstPlant.qrToken}`).set(auth(other)).expect(404);
    await t.http.get('/api/v1/qr/not-a-real-token-000000').set(auth(owner)).expect(404);
  });

  it('enforces permissions and isolation', async () => {
    await t.http.post(`${P()}/parcels/${parcelId}/plants`).set(auth(viewer)).send(center).expect(403);
    await t.http.get(`/api/v1/organizations/${otherOrg}/plants/${firstPlant.id}`).set(auth(other)).expect(404);
    await t.http.post(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}/plants/bulk`).set(auth(other)).send({ mode: 'grid', rowSpacingM: 7, plantSpacingM: 7 }).expect(404);
    const theirs = await t.http.get(`/api/v1/organizations/${otherOrg}/plants/geojson`).set(auth(other)).expect(200);
    expect(theirs.body.features).toEqual([]);
  });

  it('rejects cross-organization rows in the database itself', async () => {
    const u = (await t.owner.query('SELECT created_by FROM plants WHERE id = $1', [firstPlant.id])).rows[0].created_by;
    await expect(
      t.owner.query(
        `INSERT INTO plants (org_id, parcel_id, code, qr_token, location, location_source, created_by)
         VALUES ($1, $2, 'X-1', 'xxxxxxxxxxxxxxxxxxxxxx', ST_SetSRID(ST_MakePoint(22.4, 37.2), 4326), 'map', $3)`,
        [otherOrg, parcelId, u],
      ),
    ).rejects.toThrow(/cross-organization/);
  });

  it('handles a 1 km² orchard with ~19,000 trees', async () => {
    const big = square(LON + 0.05, LAT, 1000);
    const bigParcel = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Μεγάλος ελαιώνας', geometry: big.geometry }).expect(201)).body.id;
    const t0 = Date.now();
    const res = await t.http.post(`${P()}/parcels/${bigParcel}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 7.5, plantSpacingM: 7, marginM: 2 }).expect(200);
    const createMs = Date.now() - t0;
    expect(res.body.count).toBeGreaterThan(18000);
    expect(res.body.count).toBeLessThanOrEqual(20000);

    const t1 = Date.now();
    const whole = await t.http.get(`${P()}/plants/geojson?parcelId=${bigParcel}`).set(auth(owner)).expect(200);
    const mapMs = Date.now() - t1;
    // A parcel's own map gets every tree, not the first 5,000.
    expect(whole.body.features).toHaveLength(res.body.count);
    expect(whole.body.truncated).toBe(false);
    const all = await t.http.get(`${P()}/plants/geojson?bbox=${LON + 0.04},${LAT - 0.01},${LON + 0.07},${LAT + 0.02}`).set(auth(owner)).expect(200);
    expect(all.body.features).toHaveLength(5000);
    expect(all.body.truncated).toBe(true);
    // Capped results are stable: the same trees every time, in code order.
    const again = await t.http.get(`${P()}/plants/geojson?bbox=${LON + 0.04},${LAT - 0.01},${LON + 0.07},${LAT + 0.02}`).set(auth(owner)).expect(200);
    expect(again.body.features.map((f: any) => f.id)).toEqual(all.body.features.map((f: any) => f.id));

    const t2 = Date.now();
    const corner = `${LON + 0.05},${LAT},${LON + 0.05 + big.dLon / 10},${LAT + big.dLat / 10}`;
    const view = await t.http.get(`${P()}/plants/geojson?bbox=${corner}`).set(auth(owner)).expect(200);
    const viewMs = Date.now() - t2;
    expect(view.body.truncated).toBe(false);
    expect(view.body.features.length).toBeGreaterThan(150);

    const page = await t.http.get(`${P()}/plants?parcelId=${bigParcel}&limit=100&offset=10000`).set(auth(owner)).expect(200);
    expect(page.body.items).toHaveLength(100);
    // Generous ceilings for a shared CI machine; actual timings are printed.
    console.log(`19k trees: create ${createMs} ms, full-parcel map ${mapMs} ms, viewport ${viewMs} ms`);
    expect(createMs).toBeLessThan(30000);
    expect(viewMs).toBeLessThan(2000);
    expect(mapMs).toBeLessThan(5000);
  }, 60000);
});
