import { Pool } from 'pg';
import { auth, makeUser, startApp, TEST_APP_URL, TestContext, TestUser } from './helpers';

/** A square of `side` metres with its south-west corner at (lon, lat). */
function square(lon: number, lat: number, side = 100) {
  const phi = (lat * Math.PI) / 180;
  const mPerDegLat = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const mPerDegLon = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  const dLat = side / mPerDegLat;
  const dLon = side / mPerDegLon;
  return {
    type: 'Polygon' as const,
    coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]],
  };
}

// Near Kalamata, Messinia.
const LON = 22.11;
const LAT = 37.04;

const bowtie = {
  type: 'Polygon',
  coordinates: [[[LON, LAT], [LON + 0.001, LAT + 0.001], [LON + 0.001, LAT], [LON, LAT + 0.001], [LON, LAT]]],
};

describe('Farms, parcels and boundaries (GIS)', () => {
  let t: TestContext;
  let owner: TestUser;
  let viewer: TestUser;
  let other: TestUser;
  let orgId: string;
  let otherOrg: string;
  let farmId: string;
  let parcelId: string;
  const P = () => `/api/v1/organizations/${orgId}`;

  beforeAll(async () => {
    t = await startApp();
    [owner, viewer, other] = await Promise.all(['g-owner', 'g-viewer', 'g-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Messinia Olives' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Other Farm Co' })).body.id;
    // Business plan with a small parcel limit so the limit test stays quick.
    await t.owner.query(
      `UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business'),
              custom_limits = '{"max_parcels": 6}' WHERE org_id = $1`,
      [orgId],
    );
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: viewer.email, role: 'read_only' }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === viewer.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(viewer)).send({ token: new URL(link).hash.slice(7) }).expect(200);
  });
  afterAll(() => t.close());

  it('creates farms; read-only users can list but not create', async () => {
    const res = await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Κτήμα Βελίκας', region: 'Μεσσηνία' }).expect(201);
    farmId = res.body.id;
    await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'κτήμα βελίκας' }).expect(409);
    await t.http.post(`${P()}/farms`).set(auth(viewer)).send({ name: 'Nope' }).expect(403);
    const list = await t.http.get(`${P()}/farms`).set(auth(viewer)).expect(200);
    expect(list.body).toHaveLength(1);
  });

  it('creates a parcel and computes its area on the ellipsoid', async () => {
    const res = await t.http
      .post(`${P()}/parcels`)
      .set(auth(owner))
      .send({ farmId, name: 'Ελαιώνας Α', code: 'A-1', geometry: square(LON, LAT, 100) })
      .expect(201);
    parcelId = res.body.id;
    expect(res.body.areaM2).toBeGreaterThan(9950);
    expect(res.body.areaM2).toBeLessThan(10050);
    expect(res.body.perimeterM).toBeGreaterThan(398);
    expect(res.body.perimeterM).toBeLessThan(402);
    expect(res.body.boundary).toMatchObject({ version: 1, source: 'drawn', verificationStatus: 'unverified' });
    expect(res.body.overlaps).toEqual([]);
  });

  it('rejects invalid boundaries with a clear reason', async () => {
    const bad = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Bowtie', geometry: bowtie }).expect(422);
    expect(bad.body.code).toBe('invalid_geometry');
    expect(bad.body.reason).toMatch(/self-intersection/i);

    await t.http
      .post(`${P()}/parcels`)
      .set(auth(owner))
      .send({ farmId, name: 'Out of range', geometry: { type: 'Polygon', coordinates: [[[200, 0], [201, 0], [201, 1], [200, 0]]] } })
      .expect(400);
    const open = { type: 'Polygon', coordinates: [square(LON, LAT).coordinates[0].slice(0, 4).concat([[LON + 0.0001, LAT]])] };
    const unclosed = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Open', geometry: open }).expect(400);
    expect(JSON.stringify(unclosed.body.issues)).toMatch(/closed/);
    await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Point', geometry: { type: 'Point', coordinates: [LON, LAT] } }).expect(400);
    await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Dup code', code: 'A-1', geometry: square(LON + 0.01, LAT) }).expect(409);
  });

  it('warns about overlapping parcels without blocking', async () => {
    const res = await t.http
      .post(`${P()}/parcels`)
      .set(auth(owner))
      .send({ farmId, name: 'Ελαιώνας Β', geometry: square(LON + 0.0005, LAT, 100) })
      .expect(201);
    expect(res.body.overlaps).toHaveLength(1);
    expect(res.body.overlaps[0]).toMatchObject({ parcelId, name: 'Ελαιώνας Α' });
    expect(res.body.overlaps[0].overlapM2).toBeGreaterThan(4000);
  });

  it('keeps every boundary version when a boundary changes', async () => {
    const res = await t.http
      .post(`${P()}/parcels/${parcelId}/boundary-versions`)
      .set(auth(owner))
      .send({ geometry: square(LON, LAT, 120), source: 'gps_survey', accuracyM: 2.5, note: 'Walked with GPS' })
      .expect(201);
    expect(res.body.boundary).toMatchObject({ version: 2, source: 'gps_survey', accuracyM: 2.5 });
    expect(res.body.areaM2).toBeGreaterThan(14300);

    const versions = await t.http.get(`${P()}/parcels/${parcelId}/boundary-versions`).set(auth(viewer)).expect(200);
    expect(versions.body.map((v: any) => [v.version, v.isCurrent])).toEqual([[2, true], [1, false]]);
    expect(versions.body[1].areaM2).toBeLessThan(10050);
    expect(versions.body[1].geometry.type).toBe('MultiPolygon');

    await t.http.post(`${P()}/parcels/${parcelId}/boundary-versions`).set(auth(viewer)).send({ geometry: square(LON, LAT) }).expect(403);
  });

  it('cannot claim a drawn boundary is officially verified (database rule)', async () => {
    const ownerPool = t.owner;
    await expect(
      ownerPool.query(
        `UPDATE parcel_boundary_versions SET verification_status = 'verified_official' WHERE parcel_id = $1`,
        [parcelId],
      ),
    ).rejects.toThrow(/check constraint/);
  });

  it('filters by map viewport and search text', async () => {
    const near = `${LON - 0.01},${LAT - 0.01},${LON + 0.01},${LAT + 0.01}`;
    const far = '23.7,37.9,23.8,38.0'; // Athens
    const inView = await t.http.get(`${P()}/parcels/geojson?bbox=${near}`).set(auth(viewer)).expect(200);
    expect(inView.body.type).toBe('FeatureCollection');
    expect(inView.body.features).toHaveLength(2);
    expect(inView.body.features[0].geometry.type).toBe('MultiPolygon');
    const outOfView = await t.http.get(`${P()}/parcels/geojson?bbox=${far}`).set(auth(viewer)).expect(200);
    expect(outOfView.body.features).toHaveLength(0);

    const search = await t.http.get(`${P()}/parcels?q=${encodeURIComponent('Β')}`).set(auth(viewer)).expect(200);
    expect(search.body.items.map((p: any) => p.name)).toEqual(['Ελαιώνας Β']);
    expect(search.body.total).toBe(1);
  });

  it('isolates parcels between organizations', async () => {
    await t.http.get(`${P()}/parcels/${parcelId}`).set(auth(other)).expect(404);
    await t.http.get(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}`).set(auth(other)).expect(404);
    await t.http
      .post(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}/boundary-versions`)
      .set(auth(other))
      .send({ geometry: square(LON, LAT) })
      .expect(404);
    const res = await t.http
      .post(`/api/v1/organizations/${otherOrg}/parcels`)
      .set(auth(other))
      .send({ farmId, name: 'Stolen farm', geometry: square(LON, LAT) })
      .expect(404);
    expect(res.body.code).toBe('farm_not_found');
    const other404 = await t.http.get(`/api/v1/organizations/${otherOrg}/parcels/geojson`).set(auth(other)).expect(200);
    expect(other404.body.features).toEqual([]);
  });

  it('enforces isolation in the database even for direct queries', async () => {
    const app = new Pool({ connectionString: TEST_APP_URL });
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.org_id', $1, true)`, [otherOrg]);
      expect((await c.query('SELECT * FROM parcel_boundary_versions WHERE parcel_id = $1', [parcelId])).rowCount).toBe(0);
      expect((await c.query('SELECT * FROM parcels')).rowCount).toBe(0);
      await expect(c.query('DELETE FROM parcels')).rejects.toThrow(/permission denied/);
    } finally {
      await c.query('ROLLBACK');
      c.release();
      await app.end();
    }
  });

  it('records Greek cadastral references (KAEK) as unverified', async () => {
    const res = await t.http
      .post(`${P()}/parcels/${parcelId}/cadastral-references`)
      .set(auth(owner))
      .send({ nationalRef: '0505 1234 5678', municipality: 'Καλαμάτα' })
      .expect(201);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ nationalRef: '050512345678', source: 'user_provided', verificationStatus: 'unverified' });

    await t.http.post(`${P()}/parcels/${parcelId}/cadastral-references`).set(auth(owner)).send({ nationalRef: '050512345678' }).expect(409);
    await t.http.post(`${P()}/parcels/${parcelId}/cadastral-references`).set(auth(owner)).send({ nationalRef: '123' }).expect(400);

    await t.http.delete(`${P()}/parcels/${parcelId}/cadastral-references/${res.body[0].linkId}`).set(auth(owner)).expect(204);
    const parcel = await t.http.get(`${P()}/parcels/${parcelId}`).set(auth(owner)).expect(200);
    expect(parcel.body.cadastralReferences).toEqual([]);
  });

  it('imports GeoJSON: dry run first, all-or-nothing', async () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { name: 'Import 1' }, geometry: square(LON + 0.02, LAT) },
        { type: 'Feature', properties: { name: 'Import 2' }, geometry: square(LON + 0.03, LAT) },
        { type: 'Feature', properties: { name: 'A well' }, geometry: { type: 'Point', coordinates: [LON, LAT] } },
      ],
    };
    const dry = await t.http
      .post(`${P()}/parcels/import`)
      .set(auth(owner))
      .send({ format: 'geojson', content: JSON.stringify(fc), farmId, dryRun: true })
      .expect(200);
    expect(dry.body).toMatchObject({ dryRun: true, imported: 0, valid: 2, failed: 0 });
    expect(dry.body.skipped).toEqual([expect.objectContaining({ name: 'A well' })]);
    expect((await t.http.get(`${P()}/parcels`).set(auth(owner))).body.total).toBe(2);

    const withBad = { ...fc, features: [...fc.features, { type: 'Feature', properties: { name: 'Bad' }, geometry: bowtie }] };
    const rejected = await t.http
      .post(`${P()}/parcels/import`)
      .set(auth(owner))
      .send({ format: 'geojson', content: JSON.stringify(withBad), farmId })
      .expect(422);
    expect(rejected.body.report.failed).toBe(1);
    expect((await t.http.get(`${P()}/parcels`).set(auth(owner))).body.total).toBe(2);

    const ok = await t.http
      .post(`${P()}/parcels/import`)
      .set(auth(owner))
      .send({ format: 'geojson', content: JSON.stringify(fc), farmId })
      .expect(200);
    expect(ok.body.imported).toBe(2);
  });

  it('imports KML', async () => {
    const sq = square(LON + 0.04, LAT).coordinates[0].map(([x, y]) => `${x},${y},0`).join(' ');
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
      <kml xmlns="http://www.opengis.net/kml/2.2"><Document>
        <Placemark><name>Από Google Earth</name>
          <Polygon><outerBoundaryIs><LinearRing><coordinates>${sq}</coordinates></LinearRing></outerBoundaryIs></Polygon>
        </Placemark></Document></kml>`;
    const res = await t.http.post(`${P()}/parcels/import`).set(auth(owner)).send({ format: 'kml', content: kml, farmId }).expect(200);
    expect(res.body.imported).toBe(1);
    const list = await t.http.get(`${P()}/parcels?q=${encodeURIComponent('Google')}`).set(auth(owner)).expect(200);
    expect(list.body.items[0].boundary.source).toBe('imported_kml');

    await t.http.post(`${P()}/parcels/import`).set(auth(owner)).send({ format: 'kml', content: '<kml><broken', farmId }).expect(400);
  });

  it('enforces the plan parcel limit', async () => {
    const res = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Six', geometry: square(LON + 0.05, LAT) }).expect(201);
    expect(res.body.id).toBeDefined();
    const over = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Seven', geometry: square(LON + 0.06, LAT) }).expect(403);
    expect(over.body.code).toBe('plan_limit');
  });

  it('exports GeoJSON and KML', async () => {
    const gj = await t.http.get(`${P()}/parcels/export?format=geojson`).set(auth(viewer)).expect(200);
    expect(gj.headers['content-disposition']).toMatch(/attachment; filename="agroos-parcels-.*\.geojson"/);
    const parsed = JSON.parse(gj.text);
    expect(parsed.features).toHaveLength(6);
    expect(parsed.features[0].properties).toHaveProperty('area_m2');

    const kml = await t.http.get(`${P()}/parcels/export?format=kml`).set(auth(viewer)).expect(200);
    expect(kml.text).toContain('<Placemark><name>Ελαιώνας Α</name>');
    expect((kml.text.match(/<Placemark>/g) ?? []).length).toBe(6);
  });

  it('archives parcels and protects farms that still have parcels', async () => {
    const r = await t.http.patch(`${P()}/farms/${farmId}`).set(auth(owner)).send({ status: 'archived' }).expect(409);
    expect(r.body.code).toBe('farm_has_parcels');
    await t.http.patch(`${P()}/parcels/${parcelId}`).set(auth(owner)).send({ status: 'archived' }).expect(200);
    const list = await t.http.get(`${P()}/parcels`).set(auth(owner)).expect(200);
    expect(list.body.items.find((p: any) => p.id === parcelId)).toBeUndefined();
  });

  it('restores an archived parcel', async () => {
    const archived = await t.http.get(`${P()}/parcels?status=archived`).set(auth(owner)).expect(200);
    expect(archived.body.items.map((p: any) => p.id)).toContain(parcelId);
    await t.http.patch(`${P()}/parcels/${parcelId}`).set(auth(viewer)).send({ status: 'active' }).expect(403);
    await t.http.patch(`${P()}/parcels/${parcelId}`).set(auth(owner)).send({ status: 'active' }).expect(200);
    const list = await t.http.get(`${P()}/parcels`).set(auth(owner)).expect(200);
    expect(list.body.items.map((p: any) => p.id)).toContain(parcelId);
    await t.http.patch(`${P()}/parcels/${parcelId}`).set(auth(owner)).send({ status: 'archived' }).expect(200);
  });

  it('audits boundary changes', async () => {
    const res = await t.http.get(`${P()}/audit-events?entityType=parcel_boundary`).set(auth(owner)).expect(200);
    expect(res.body.items[0]).toMatchObject({ action: 'version_added', before: { version: 1 }, after: { version: 2, source: 'gps_survey' } });
  });

  it('permanently deletes an empty parcel created by mistake, and audits it', async () => {
    const res = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Λάθος', geometry: square(LON + 0.08, LAT) }).expect(201);
    const id = res.body.id;
    await t.http.post(`${P()}/parcels/${id}/boundary-versions`).set(auth(owner)).send({ geometry: square(LON + 0.08, LAT, 120), source: 'drawn' }).expect(201);
    await t.http.post(`${P()}/parcels/${id}/cadastral-references`).set(auth(owner)).send({ nationalRef: '480011234567' }).expect(201);

    await t.http.delete(`${P()}/parcels/${id}`).set(auth(viewer)).expect(403);
    await t.http.delete(`/api/v1/organizations/${otherOrg}/parcels/${id}`).set(auth(other)).expect(404);
    await t.http.delete(`${P()}/parcels/${id}`).set(auth(owner)).expect(200);
    await t.http.get(`${P()}/parcels/${id}`).set(auth(owner)).expect(404);
    await t.http.delete(`${P()}/parcels/${id}`).set(auth(owner)).expect(404);

    const audit = await t.http.get(`${P()}/audit-events?entityType=parcel`).set(auth(owner)).expect(200);
    expect(audit.body.items.find((e: any) => e.entityId === id && e.action === 'deleted')).toMatchObject({ before: { name: 'Λάθος', boundaryVersions: 2 } });
  });
});
