import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}
function athensDay(d: Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens' }).format(d);
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg body '.repeat(50))]);
const PDF = Buffer.from('%PDF-1.4\n% test document\n');

const LON = 22.1;
const LAT = 37.3;

describe('Agricultural activities', () => {
  let t: TestContext;
  let owner: TestUser;
  let employee: TestUser;
  let viewer: TestUser;
  let other: TestUser;
  let orgId: string;
  let otherOrg: string;
  let parcelId: string;
  let parcel2: string;
  let parcelArea: number;
  let seasonId: string;
  let employeeId: string;
  let copper: any; // plant protection product with authorization and 14-day PHI
  let unlicensed: any;
  let fertilizer: any;
  let spraying: any;
  let trees: string[];
  const P = () => `/api/v1/organizations/${orgId}`;

  async function addMember(u: TestUser, role: string) {
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: u.email, role }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === u.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(u)).send({ token: new URL(link).hash.slice(7) }).expect(200);
  }

  beforeAll(async () => {
    t = await startApp();
    [owner, employee, viewer, other] = await Promise.all(['ac-owner', 'ac-employee', 'ac-viewer', 'ac-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Εργασιών' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Άλλο κτήμα' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = $1`, [orgId]);
    await addMember(employee, 'employee');
    await addMember(viewer, 'read_only');
    employeeId = (await t.owner.query('SELECT id FROM users WHERE email = $1', [employee.email])).rows[0].id;

    const farmId = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    const p1 = await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Λόγγος', geometry: square(LON, LAT) }).expect(201);
    parcelId = p1.body.id;
    parcelArea = p1.body.areaM2;
    parcel2 = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId, name: 'Ρέμα', geometry: square(LON + 0.01, LAT) })).body.id;
    const cat = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    const variety = cat.varieties.find((v: any) => v.varietyName === 'Κορωνέικη').id;
    seasonId = (
      await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: variety, startDate: '2015-01-01', cultivatedAreaM2: 9000 }).expect(201)
    ).body.id;
    await t.http.post(`${P()}/parcels/${parcelId}/plants/bulk`).set(auth(owner)).send({ mode: 'grid', rowSpacingM: 20, plantSpacingM: 20, marginM: 5 }).expect(200);
    trees = (await t.http.get(`${P()}/plants?parcelId=${parcelId}&limit=10`).set(auth(owner))).body.items.map((p: any) => p.id);
  });
  afterAll(() => t.close());

  describe('product catalogue', () => {
    it('keeps products with authorization number and pre-harvest interval', async () => {
      const res = await t.http
        .post(`${P()}/products`)
        .set(auth(owner))
        .send({ name: 'Cuprofix 30', kind: 'crop_protection', activeIngredient: 'Χαλκός (οξυχλωριούχος)', authorizationNumber: '60134', defaultUnit: 'kg', phiDays: 14, reentryHours: 24 })
        .expect(201);
      copper = res.body;
      expect(copper).toMatchObject({ phiDays: 14, authorizationNumber: '60134', status: 'active' });
      unlicensed = (await t.http.post(`${P()}/products`).set(auth(owner)).send({ name: 'Θειάφι χύμα', kind: 'crop_protection', defaultUnit: 'kg' }).expect(201)).body;
      fertilizer = (await t.http.post(`${P()}/products`).set(auth(employee)).send({ name: 'NPK 20-10-10', kind: 'fertilizer', defaultUnit: 'kg' }).expect(201)).body;

      const dup = await t.http.post(`${P()}/products`).set(auth(owner)).send({ name: 'cuprofix 30', kind: 'other', defaultUnit: 'kg' }).expect(409);
      expect(dup.body.code).toBe('product_name_taken');
      await t.http.post(`${P()}/products`).set(auth(viewer)).send({ name: 'X', kind: 'other', defaultUnit: 'kg' }).expect(403);
      await t.http.get(`/api/v1/organizations/${otherOrg}/products`).set(auth(owner)).expect(404);
    });
  });

  describe('recording', () => {
    it('records a spraying with products, cost, weather and the responsible person', async () => {
      const started = daysAgo(5);
      const res = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(owner))
        .send({
          type: 'spraying',
          startedAt: started.toISOString(),
          endedAt: new Date(started.getTime() + 2 * 3600_000).toISOString(),
          responsibleUserId: employeeId,
          performedBy: 'Συνεργείο Παππά',
          cost: 40,
          weather: { temperatureC: 18.5, windKmh: 6, humidityPct: 60, conditions: 'clear' },
          products: [{ productId: copper.id, quantity: 3, unit: 'kg', rate: 0.3, rateUnit: 'kg_per_stremma', cost: 25.5 }],
          notes: 'Κατά του κυκλοκονίου',
        })
        .expect(201);
      spraying = res.body;
      expect(res.body).toMatchObject({
        type: 'spraying',
        status: 'recorded',
        version: 1,
        cropSeasonId: seasonId, // the parcel's only crop on that day
        target: 'whole_parcel',
        areaM2: parcelArea,
        responsible: { id: employeeId },
        costMinor: 4000,
        totalCostMinor: 6550,
        currency: 'EUR',
        weather: { temperatureC: 18.5, conditions: 'clear' },
        warnings: [],
      });
      expect(res.body.chainId).toBe(res.body.id);
      expect(res.body.products[0]).toMatchObject({ productName: 'Cuprofix 30', authorizationNumber: '60134', phiDays: 14, quantity: 3, rate: 0.3, costMinor: 2550 });
      const until = new Date(Date.parse(`${athensDay(started)}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
      expect(res.body.phiUntil).toBe(until);
    });

    it('warns about plant protection products without an authorization number', async () => {
      const res = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(employee))
        .send({ type: 'disease_management', startedAt: daysAgo(30).toISOString(), products: [{ productId: unlicensed.id, quantity: 5, unit: 'kg' }] })
        .expect(201);
      expect(res.body.warnings).toEqual([{ code: 'missing_authorization', productName: 'Θειάφι χύμα' }]);
    });

    it('clips a treated area to the parcel', async () => {
      // Western half of the parcel plus a strip outside it.
      const sq = square(LON, LAT);
      const midLon = (sq.coordinates[0][0][0] + sq.coordinates[0][1][0]) / 2;
      const area = { type: 'Polygon', coordinates: [[[LON - 0.001, LAT], [midLon, LAT], [midLon, sq.coordinates[0][2][1]], [LON - 0.001, sq.coordinates[0][2][1]], [LON - 0.001, LAT]]] };
      const res = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(owner))
        .send({ type: 'fertilization', startedAt: daysAgo(40).toISOString(), target: 'area', area, products: [{ productId: fertilizer.id, quantity: 100, unit: 'kg' }] })
        .expect(201);
      expect(res.body.areaM2).toBeGreaterThan(parcelArea * 0.48);
      expect(res.body.areaM2).toBeLessThan(parcelArea * 0.52);

      const outside = square(LON + 0.05, LAT);
      const bad = await t.http.post(`${P()}/parcels/${parcelId}/activities`).set(auth(owner)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString(), target: 'area', area: outside }).expect(422);
      expect(bad.body.code).toBe('area_outside_parcel');
    });

    it('records work on selected trees', async () => {
      const res = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(employee))
        .send({ type: 'pruning', startedAt: daysAgo(60).toISOString(), target: 'trees', plantIds: trees.slice(0, 3) })
        .expect(201);
      expect(res.body).toMatchObject({ target: 'trees', plantCount: 3, areaM2: 0 });
      const forTree = await t.http.get(`${P()}/activities?plantId=${trees[0]}`).set(auth(viewer)).expect(200);
      expect(forTree.body.items.map((a: any) => a.id)).toContain(res.body.id);

      const other = (await t.http.post(`${P()}/parcels/${parcel2}/plants`).set(auth(owner)).send({ lon: LON + 0.0103, lat: LAT + 0.0003 }).expect(201)).body.id;
      const bad = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(owner))
        .send({ type: 'pruning', startedAt: daysAgo(1).toISOString(), target: 'trees', plantIds: [trees[0], other] })
        .expect(422);
      expect(bad.body.code).toBe('plants_not_on_parcel');
    });

    it('validates activities', async () => {
      const A = `${P()}/parcels/${parcelId}/activities`;
      await t.http.post(A).set(auth(owner)).send({ type: 'pruning', startedAt: new Date(Date.now() + 5 * 86_400_000).toISOString() }).expect(400);
      await t.http.post(A).set(auth(owner)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString(), harvestQuantity: 10, harvestUnit: 'kg' }).expect(400);
      await t.http.post(A).set(auth(owner)).send({ type: 'other', startedAt: daysAgo(1).toISOString() }).expect(400);
      await t.http.post(A).set(auth(owner)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString(), endedAt: daysAgo(2).toISOString() }).expect(400);
      await t.http.post(A).set(auth(owner)).send({ type: 'spraying', startedAt: daysAgo(1).toISOString(), products: [{ productId: copper.id, quantity: 1, unit: 'kg', rate: 1 }] }).expect(400);
      const otherId = (await t.owner.query('SELECT id FROM users WHERE email = $1', [other.email])).rows[0].id;
      const notMember = await t.http.post(A).set(auth(owner)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString(), responsibleUserId: otherId }).expect(422);
      expect(notMember.body.code).toBe('not_a_member');
      await t.http.post(A).set(auth(viewer)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString() }).expect(403);
      await t.http.post(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}/activities`).set(auth(other)).send({ type: 'pruning', startedAt: daysAgo(1).toISOString() }).expect(404);
    });

    it('lists who can be responsible', async () => {
      const res = await t.http.get(`${P()}/activity-people`).set(auth(employee)).expect(200);
      expect(res.body.map((p: any) => p.id)).toContain(employeeId);
    });
  });

  describe('harvest and pre-harvest intervals', () => {
    it('warns when a harvest falls inside a pre-harvest interval', async () => {
      const res = await t.http
        .post(`${P()}/parcels/${parcelId}/activities`)
        .set(auth(owner))
        .send({ type: 'harvesting', startedAt: daysAgo(1).toISOString(), harvestQuantity: 1250, harvestUnit: 'kg', harvestQuality: 'Καλή, χωρίς δάκο' })
        .expect(201);
      expect(res.body.harvest).toEqual({ quantity: 1250, unit: 'kg', quality: 'Καλή, χωρίς δάκο' });
      expect(res.body.warnings).toEqual([
        expect.objectContaining({ code: 'phi_not_elapsed', productName: 'Cuprofix 30', until: spraying.phiUntil, activityId: spraying.id }),
      ]);
      // On a parcel without recent sprays there is nothing to warn about.
      const clean = await t.http.post(`${P()}/parcels/${parcel2}/activities`).set(auth(owner)).send({ type: 'harvesting', startedAt: daysAgo(1).toISOString(), harvestQuantity: 3, harvestUnit: 't' }).expect(201);
      expect(clean.body.warnings).toEqual([]);
    });

    it('keeps the product as it was when used', async () => {
      await t.http.patch(`${P()}/products/${copper.id}`).set(auth(owner)).send({ name: 'Cuprofix 30 Disperss', phiDays: 21 }).expect(200);
      const res = await t.http.get(`${P()}/activities/${spraying.id}`).set(auth(viewer)).expect(200);
      expect(res.body.products[0]).toMatchObject({ productName: 'Cuprofix 30', phiDays: 14 });
      const list = await t.http.get(`${P()}/products`).set(auth(viewer)).expect(200);
      expect(list.body.find((p: any) => p.id === copper.id)).toMatchObject({ name: 'Cuprofix 30 Disperss', usedCount: 1 });
    });
  });

  describe('corrections keep the history', () => {
    let v2: any;

    it('adds a new version and keeps the old one', async () => {
      const res = await t.http
        .post(`${P()}/activities/${spraying.id}/corrections`)
        .set(auth(owner))
        .send({
          reason: 'Λάθος ποσότητα: ήταν 4 κιλά',
          type: 'spraying',
          startedAt: spraying.startedAt,
          responsibleUserId: employeeId,
          cost: 40,
          products: [{ productId: copper.id, quantity: 4, unit: 'kg', rate: 0.4, rateUnit: 'kg_per_stremma', cost: 34 }],
        })
        .expect(201);
      v2 = res.body;
      expect(v2).toMatchObject({ version: 2, chainId: spraying.chainId, status: 'recorded', correctionReason: 'Λάθος ποσότητα: ήταν 4 κιλά' });
      expect(v2.id).not.toBe(spraying.id);
      // The new version snapshots the product as it is now.
      expect(v2.products[0]).toMatchObject({ quantity: 4, productName: 'Cuprofix 30 Disperss', phiDays: 21 });

      const old = await t.http.get(`${P()}/activities/${spraying.id}`).set(auth(owner)).expect(200);
      expect(old.body).toMatchObject({ status: 'superseded', currentVersionId: v2.id });
      expect(old.body.products[0].quantity).toBe(3);
      const detail = await t.http.get(`${P()}/activities/${v2.id}`).set(auth(owner)).expect(200);
      expect(detail.body.versions.map((v: any) => [v.version, v.status])).toEqual([[2, 'recorded'], [1, 'superseded']]);

      const list = await t.http.get(`${P()}/activities?type=spraying`).set(auth(owner)).expect(200);
      expect(list.body.items.map((a: any) => a.id)).toEqual([v2.id]);
    });

    it('refuses to change an old version or to correct without a reason', async () => {
      const stale = await t.http
        .post(`${P()}/activities/${spraying.id}/corrections`)
        .set(auth(owner))
        .send({ reason: 'Δεύτερη διόρθωση', type: 'spraying', startedAt: spraying.startedAt })
        .expect(409);
      expect(stale.body).toMatchObject({ code: 'activity_superseded', currentId: v2.id });
      await t.http.post(`${P()}/activities/${v2.id}/corrections`).set(auth(owner)).send({ type: 'spraying', startedAt: spraying.startedAt }).expect(400);
    });

    it('cannot be edited in the database either', async () => {
      await expect(t.owner.query(`UPDATE activities SET notes = 'σβησμένο' WHERE id = $1`, [v2.id])).rejects.toThrow(/new version/);
      await expect(t.owner.query(`UPDATE activities SET status = 'recorded' WHERE id = $1`, [spraying.id])).rejects.toThrow(/history/);
    });

    it('voids a mistaken activity and keeps the record', async () => {
      const a = (await t.http.post(`${P()}/parcels/${parcelId}/activities`).set(auth(owner)).send({ type: 'irrigation', startedAt: daysAgo(3).toISOString() }).expect(201)).body;
      await t.http.post(`${P()}/activities/${a.id}/void`).set(auth(owner)).send({ reason: 'x' }).expect(400);
      const res = await t.http.post(`${P()}/activities/${a.id}/void`).set(auth(owner)).send({ reason: 'Καταχωρήθηκε σε λάθος χωράφι' }).expect(200);
      expect(res.body).toMatchObject({ status: 'voided', voided: { reason: 'Καταχωρήθηκε σε λάθος χωράφι' } });
      const list = await t.http.get(`${P()}/activities?type=irrigation`).set(auth(owner)).expect(200);
      expect(list.body.total).toBe(0);
      const all = await t.http.get(`${P()}/activities?type=irrigation&includeVoided=true`).set(auth(owner)).expect(200);
      expect(all.body.items[0].status).toBe('voided');
      await t.http.post(`${P()}/activities/${a.id}/corrections`).set(auth(owner)).send({ reason: 'επαναφορά', type: 'irrigation', startedAt: a.startedAt }).expect(409);

      const audit = await t.http.get(`${P()}/audit-events?entityType=activity`).set(auth(owner)).expect(200);
      expect(audit.body.items.map((e: any) => e.action)).toEqual(expect.arrayContaining(['created', 'corrected', 'voided']));
    });
  });

  describe('photos and documents', () => {
    let photo: any;

    it('stores a photo and serves it only to members', async () => {
      const res = await t.http
        .post(`${P()}/activities/${spraying.id}/attachments`)
        .set(auth(employee))
        .field('caption', 'Φύλλα πριν τον ψεκασμό')
        .attach('file', JPEG, { filename: '../../IMG_2031.jpg', contentType: 'image/jpeg' })
        .expect(201);
      photo = res.body;
      expect(photo).toMatchObject({ kind: 'photo', fileName: 'IMG_2031.jpg', contentType: 'image/jpeg', sizeBytes: JPEG.length, caption: 'Φύλλα πριν τον ψεκασμό' });

      const got = await t.http.get(`${P()}/attachments/${photo.id}/content`).set(auth(viewer)).buffer(true).parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (d: Buffer) => parts.push(d));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      }).expect(200);
      expect(got.headers['content-type']).toBe('image/jpeg');
      expect(Buffer.compare(got.body, JPEG)).toBe(0);
      await t.http.get(`/api/v1/organizations/${otherOrg}/attachments/${photo.id}/content`).set(auth(other)).expect(404);
      await t.http.get(`${P()}/attachments/${photo.id}/content`).set(auth(other)).expect(404);
    });

    it('accepts a phone-chosen id so a repeated upload adds nothing, and never reuses another organization\'s id', async () => {
      const id = '7b0f2c44-3a62-4d0e-9d57-1c8f6a2e9b10';
      const send = () =>
        t.http.post(`${P()}/activities/${spraying.id}/attachments`).set(auth(employee)).field('id', id).attach('file', JPEG, { filename: 'a.jpg', contentType: 'image/jpeg' });
      const first = await send().expect(201);
      expect(first.body.id).toBe(id);
      const again = await send().expect(201);
      expect(again.body.id).toBe(id);
      const n = await t.owner.query('SELECT count(*)::int AS n FROM attachments WHERE id = $1', [id]);
      expect(n.rows[0].n).toBe(1);
      // Keep later tests' expectations about this activity's photos unchanged.
      await t.owner.query('DELETE FROM attachments WHERE id = $1', [id]);
      // Another organization cannot use that id.
      const otherAct = (await t.owner.query(`SELECT id FROM activities WHERE org_id = $1 LIMIT 1`, [otherOrg])).rows[0];
      if (otherAct) {
        await t.http.post(`/api/v1/organizations/${otherOrg}/activities/${otherAct.id}/attachments`).set(auth(other)).field('id', id).attach('file', JPEG, { filename: 'a.jpg', contentType: 'image/jpeg' }).expect((r) => expect(r.status).toBeGreaterThanOrEqual(404));
      }
    });

    it('keeps photos when the activity is corrected', async () => {
      // Uploaded to version 1 (now superseded): it belongs to the activity, so version 2 shows it.
      const current = (await t.http.get(`${P()}/activities/${spraying.id}`).set(auth(owner))).body.currentVersionId;
      const res = await t.http.get(`${P()}/activities/${current}`).set(auth(owner)).expect(200);
      expect(res.body.attachments.map((a: any) => a.id)).toEqual([photo.id]);
      expect(res.body.photoCount).toBe(1);
      const doc = await t.http.post(`${P()}/activities/${current}/attachments`).set(auth(owner)).attach('file', PDF, 'Συνταγή γεωπόνου.pdf').expect(201);
      expect(doc.body).toMatchObject({ kind: 'document', contentType: 'application/pdf', fileName: 'Συνταγή γεωπόνου.pdf' });
    });

    it('accepts only photos and PDF, within the size limit', async () => {
      const bad = await t.http.post(`${P()}/activities/${spraying.id}/attachments`).set(auth(owner)).attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'x.jpg', contentType: 'image/jpeg' }).expect(415);
      expect(bad.body.code).toBe('unsupported_file');
      const big = Buffer.concat([JPEG, Buffer.alloc(3 * 1024 * 1024)]);
      const tooBig = await t.http.post(`${P()}/activities/${spraying.id}/attachments`).set(auth(owner)).attach('file', big, 'big.jpg').expect(413);
      expect(tooBig.body.code).toBe('file_too_large');
      await t.http.post(`${P()}/activities/${spraying.id}/attachments`).set(auth(viewer)).attach('file', JPEG, 'a.jpg').expect(403);
    });

    it('removes a photo from view but keeps the record', async () => {
      await t.http.post(`${P()}/attachments/${photo.id}/remove`).set(auth(owner)).expect(204);
      await t.http.get(`${P()}/attachments/${photo.id}/content`).set(auth(owner)).expect(404);
      const row = (await t.owner.query('SELECT status, removed_at FROM attachments WHERE id = $1', [photo.id])).rows[0];
      expect(row.status).toBe('removed');
    });
  });

  describe('in the passport and on the tree', () => {
    let photoId: string;
    let recipient: TestUser;

    beforeAll(async () => {
      recipient = await makeUser('ac-recipient');
      const current = (await t.http.get(`${P()}/activities?type=spraying`).set(auth(owner))).body.items[0].id;
      photoId = (await t.http.post(`${P()}/activities/${current}/attachments`).set(auth(owner)).attach('file', JPEG, 'leaves.jpg').expect(201)).body.id;
    });

    it('shows activities, pre-harvest intervals, production and costs', async () => {
      const pp = (await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(owner)).expect(200)).body;
      expect(pp.activities.byType.map((x: any) => x.type)).toEqual(expect.arrayContaining(['spraying', 'harvesting', 'pruning', 'fertilization']));
      expect(pp.activities.byType.find((x: any) => x.type === 'irrigation')).toBeUndefined(); // voided
      const spray = pp.activities.recent.find((a: any) => a.type === 'spraying');
      expect(spray.products[0]).toMatchObject({ productName: 'Cuprofix 30 Disperss', authorizationNumber: '60134', quantity: 4 });
      expect(pp.activities.phiActive[0]).toMatchObject({ productName: 'Cuprofix 30 Disperss' });
      expect(pp.activities.photos.map((p: any) => p.id)).toEqual([photoId]);

      const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric' }).format(daysAgo(1)));
      const prod = pp.production.byYear.find((y: any) => y.year === year && y.unit === 'kg');
      expect(prod).toMatchObject({ quantity: 1250, harvests: 1, varietyName: 'Κορωνέικη' });
      expect(prod.perTree).toBeCloseTo(1250 / pp.production.treeCount, 1);

      const costYear = pp.costs.byYear.find((y: any) => y.year === Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric' }).format(daysAgo(5))));
      expect(costYear.byType.find((x: any) => x.type === 'spraying').totalMinor).toBe(4000 + 3400);
      expect(pp.timeline.items.some((i: any) => i.type === 'activity' && i.data.activityType === 'harvesting' && i.data.harvest.quantity === 1250)).toBe(true);
    });

    it('lets a share recipient see activity photos only with the activities section', async () => {
      const withAct = (await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: recipient.email, sections: ['activities'] }).expect(201)).body.id;
      const pp = (await t.http.get(`/api/v1/shared/${withAct}/passport`).set(auth(recipient)).expect(200)).body;
      expect(pp.activities.recent.every((a: any) => a.notes === null)).toBe(true);
      expect(pp.production).toBeUndefined();
      expect(pp.costs).toBeUndefined();
      await t.http.get(`/api/v1/shared/${withAct}/attachments/${photoId}/content`).set(auth(recipient)).expect(200);
      await t.http.get(`/api/v1/shared/${withAct}/attachments/${photoId}/content`).set(auth(other)).expect(404);

      await t.http.patch(`${P()}/shares/${withAct}`).set(auth(owner)).send({ sections: ['crops'] }).expect(200);
      await t.http.get(`/api/v1/shared/${withAct}/attachments/${photoId}/content`).set(auth(recipient)).expect(404);
    });

    it('lists on each tree the work that reached it', async () => {
      const res = await t.http.get(`${P()}/plants/${trees[0]}`).set(auth(viewer)).expect(200);
      const types = res.body.activities.map((a: any) => a.type);
      expect(types).toEqual(expect.arrayContaining(['pruning', 'spraying', 'harvesting']));
      expect(types).not.toContain('irrigation');
    });
  });
});
