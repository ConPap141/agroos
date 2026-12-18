import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const phi = (lat * Math.PI) / 180;
  const dLat = side / (111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi));
  const dLon = side / (111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}

describe('Crops: catalogue, seasons, area rules and rotation', () => {
  let t: TestContext;
  let owner: TestUser;
  let agronomist: TestUser;
  let other: TestUser;
  let orgId: string;
  let otherOrg: string;
  let parcelId: string;
  let parcelArea: number;
  let koroneiki: string;
  let durum: string;
  let oliveSeason: string;
  const P = () => `/api/v1/organizations/${orgId}`;

  beforeAll(async () => {
    t = await startApp();
    [owner, agronomist, other] = await Promise.all(['c-owner', 'c-agro', 'c-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Crop Test Farm' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Other Crops' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = $1`, [orgId]);
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: agronomist.email, role: 'agronomist' }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === agronomist.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(agronomist)).send({ token: new URL(link).hash.slice(7) }).expect(200);

    const farm = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Κτήμα' })).body.id;
    const parcel = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Χωράφι', geometry: square(22.2, 37.1) })).body;
    parcelId = parcel.id;
    parcelArea = parcel.areaM2;
  });
  afterAll(() => t.close());

  it('serves a catalogue with cultivation models and Greek varieties', async () => {
    const res = await t.http.get(`${P()}/crop-catalog`).set(auth(agronomist)).expect(200);
    const olive = res.body.find((c: any) => c.key === 'olive');
    expect(olive).toMatchObject({ cultivationModel: 'individual', isPerennial: true, nameEl: 'Ελαιόδεντρα' });
    koroneiki = olive.varieties.find((v: any) => v.varietyName === 'Κορωνέικη').id;
    expect(res.body.find((c: any) => c.key === 'vineyard').cultivationModel).toBe('row');
    const cereals = res.body.find((c: any) => c.key === 'cereals');
    expect(cereals.cultivationModel).toBe('area');
    durum = cereals.varieties.find((v: any) => v.speciesEn === 'Durum wheat').id;
  });

  it('records a crop with its details and keeps dates exact', async () => {
    const res = await t.http
      .post(`${P()}/parcels/${parcelId}/crop-seasons`)
      .set(auth(owner))
      .send({
        varietyId: koroneiki,
        startDate: '2015-03-01',
        cultivatedAreaM2: 6000,
        plantingDensity: 12,
        densityUnit: 'plants_per_stremma',
        plantSpacingM: 7,
        irrigationMethod: 'drip',
        soil: { texture: 'loamy', ph: 7.4 },
      })
      .expect(201);
    oliveSeason = res.body.id;
    expect(res.body).toMatchObject({
      cultivationModel: 'individual',
      startDate: '2015-03-01',
      endDate: null,
      cultivatedAreaM2: 6000,
      plantingDensity: 12,
      irrigationMethod: 'drip',
      soil: { texture: 'loamy', ph: 7.4 },
      category: { key: 'olive' },
      variety: { varietyName: 'Κορωνέικη' },
    });
  });

  it('refuses crops that would cover more than the parcel, and says how much is free', async () => {
    const res = await t.http
      .post(`${P()}/parcels/${parcelId}/crop-seasons`)
      .set(auth(owner))
      .send({ varietyId: durum, startDate: '2020-11-01', cultivatedAreaM2: 5000 })
      .expect(422);
    expect(res.body.code).toBe('area_exceeds_parcel');
    expect(res.body.occupiedM2).toBe(6000);
    expect(res.body.availableM2).toBeCloseTo(parcelArea - 6000, 0);

    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: durum, startDate: '2020-11-01', cultivatedAreaM2: 3900 }).expect(201);
    const view = await t.http.get(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(agronomist)).expect(200);
    expect(view.body.current).toHaveLength(2);
    expect(view.body.cultivatedNowM2).toBe(9900);
  });

  it('validates input', async () => {
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: durum, startDate: '2021-01-01', cultivatedAreaM2: 10, plantingDensity: 5 }).expect(400);
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: durum, startDate: '01/01/2021', cultivatedAreaM2: 10 }).expect(400);
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: durum, startDate: '2021-01-01', cultivatedAreaM2: -5 }).expect(400);
  });

  it('only allows crop:write roles to change crops', async () => {
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(agronomist)).send({ varietyId: durum, startDate: '2021-01-01', cultivatedAreaM2: 10 }).expect(403);
    await t.http.post(`${P()}/crop-seasons/${oliveSeason}/end`).set(auth(agronomist)).send({ endDate: '2024-01-01' }).expect(403);
  });

  it('ends a crop, keeps it in the rotation history, and frees its area from that date', async () => {
    await t.http.post(`${P()}/crop-seasons/${oliveSeason}/end`).set(auth(owner)).send({ endDate: '2024-11-01', reason: 'Εκρίζωση' }).expect(201);

    // Overlapping the olive period: still refused.
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: koroneiki, startDate: '2024-06-01', cultivatedAreaM2: 6000 }).expect(422);
    // After it ended: allowed.
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: koroneiki, startDate: '2025-01-15', cultivatedAreaM2: 6000 }).expect(201);

    const view = await t.http.get(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).expect(200);
    expect(view.body.history).toHaveLength(1);
    expect(view.body.history[0]).toMatchObject({ status: 'ended', startDate: '2015-03-01', endDate: '2024-11-01', endReason: 'Εκρίζωση' });
    expect(view.body.current.map((s: any) => s.startDate)).toEqual(['2025-01-15', '2020-11-01']);

    await t.http.post(`${P()}/crop-seasons/${oliveSeason}/end`).set(auth(owner)).send({ endDate: '2024-12-01' }).expect(409);
  });

  it('cancels a mistaken entry without deleting it', async () => {
    const wrong = await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: durum, startDate: '2026-01-01', cultivatedAreaM2: 50 }).expect(201);
    await t.http.post(`${P()}/crop-seasons/${wrong.body.id}/end`).set(auth(owner)).send({ endDate: '2026-01-02', outcome: 'cancelled', reason: 'Λάθος καταχώριση' }).expect(201);
    const view = await t.http.get(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).expect(200);
    expect([...view.body.current, ...view.body.history].find((s: any) => s.id === wrong.body.id)).toBeUndefined();
    const audit = await t.http.get(`${P()}/audit-events?entityType=crop_season`).set(auth(owner)).expect(200);
    expect(audit.body.items.some((e: any) => e.entityId === wrong.body.id && e.action === 'cancelled')).toBe(true);
  });

  it('checks area again when a crop is edited', async () => {
    const view = await t.http.get(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).expect(200);
    const wheat = view.body.current.find((s: any) => s.category.key === 'cereals');
    await t.http.patch(`${P()}/crop-seasons/${wheat.id}`).set(auth(owner)).send({ cultivatedAreaM2: 9000 }).expect(422);
    const ok = await t.http.patch(`${P()}/crop-seasons/${wheat.id}`).set(auth(owner)).send({ cultivatedAreaM2: 3500, productionSeason: '2025-2026' }).expect(200);
    expect(ok.body).toMatchObject({ cultivatedAreaM2: 3500, productionSeason: '2025-2026' });
  });

  it('lets organizations add their own varieties, invisible to others', async () => {
    const cat = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    const v = await t.http
      .post(`${P()}/crop-varieties`)
      .set(auth(owner))
      .send({ categoryId: cat.id, speciesEl: 'Ελιά', speciesEn: 'Olive', scientificName: 'Olea europaea', varietyName: 'Τοπική Βελίκας' })
      .expect(201);
    await t.http.post(`${P()}/crop-varieties`).set(auth(owner)).send({ categoryId: cat.id, speciesEl: 'Ελιά', speciesEn: 'Olive', varietyName: 'τοπική βελίκας' }).expect(409);

    const mine = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    expect(mine.varieties.find((x: any) => x.id === v.body.id)).toMatchObject({ custom: true });
    const theirs = (await t.http.get(`/api/v1/organizations/${otherOrg}/crop-catalog`).set(auth(other))).body.find((c: any) => c.key === 'olive');
    expect(theirs.varieties.find((x: any) => x.id === v.body.id)).toBeUndefined();

    const otherFarm = (await t.http.post(`/api/v1/organizations/${otherOrg}/farms`).set(auth(other)).send({ name: 'F' })).body.id;
    const otherParcel = (await t.http.post(`/api/v1/organizations/${otherOrg}/parcels`).set(auth(other)).send({ farmId: otherFarm, name: 'P', geometry: square(22.3, 37.1) })).body.id;
    const r = await t.http
      .post(`/api/v1/organizations/${otherOrg}/parcels/${otherParcel}/crop-seasons`)
      .set(auth(other))
      .send({ varietyId: v.body.id, startDate: '2025-01-01', cultivatedAreaM2: 100 })
      .expect(404);
    expect(r.body.code).toBe('variety_not_found');

    const custom = await t.http.post(`${P()}/crop-categories`).set(auth(owner)).send({ nameEl: 'Μανιτάρια', nameEn: 'Mushrooms', cultivationModel: 'custom' }).expect(201);
    expect(custom.body.key).toMatch(/^custom_/);
  });

  it('isolates crops between organizations', async () => {
    await t.http.get(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}/crop-seasons`).set(auth(other)).expect(404);
    await t.http.get(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(other)).expect(404);
    await t.http.post(`/api/v1/organizations/${otherOrg}/crop-seasons/${oliveSeason}/end`).set(auth(other)).send({ endDate: '2025-01-01' }).expect(404);
  });

  it('summarises crop distribution', async () => {
    const res = await t.http.get(`${P()}/crops/summary`).set(auth(agronomist)).expect(200);
    expect(res.body.byCategory.map((c: any) => [c.key, c.areaM2])).toEqual([['olive', 6000], ['cereals', 3500]]);
    expect(res.body.cultivatedM2).toBe(9500);
    expect(res.body.uncultivatedM2).toBeCloseTo(parcelArea - 9500, 0);
  });

  it('warns when a smaller boundary leaves crops larger than the parcel', async () => {
    const res = await t.http.post(`${P()}/parcels/${parcelId}/boundary-versions`).set(auth(owner)).send({ geometry: square(22.2, 37.1, 80) }).expect(201);
    expect(res.body.cropAreaExcessM2).toBeGreaterThan(3000);
  });

  it('enforces the area rule in the database itself', async () => {
    const org = await t.owner.query('SELECT org_id, variety_id, created_by FROM crop_seasons WHERE parcel_id = $1 LIMIT 1', [parcelId]);
    const r = org.rows[0];
    await expect(
      t.owner.query(
        `INSERT INTO crop_seasons (org_id, parcel_id, variety_id, cultivation_model, start_date, cultivated_area_m2, created_by)
         VALUES ($1, $2, $3, 'area', '2027-01-01', 100000, $4)`,
        [r.org_id, parcelId, r.variety_id, r.created_by],
      ),
    ).rejects.toThrow(/area_exceeds_parcel/);
  });
});
