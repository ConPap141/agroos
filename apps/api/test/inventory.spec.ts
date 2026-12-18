import { fromBase, toBase } from '@agroos/shared';
import { randomUUID } from 'node:crypto';
import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}
const now = () => new Date().toISOString();

describe('stock units', () => {
  it('converts to and from the base unit exactly', () => {
    expect(toBase(1.5, 'kg')).toBe(1500);
    expect(toBase(2, 't')).toBe(2_000_000);
    expect(toBase(0.25, 'l')).toBe(250);
    expect(toBase(1, 'm3')).toBe(1_000_000);
    expect(fromBase(1500, 'kg')).toBe(1.5);
    expect(fromBase(250, 'l')).toBe(0.25);
  });
});

describe('Inventory', () => {
  let t: TestContext;
  let owner: TestUser, viewer: TestUser, other: TestUser;
  let orgId: string, otherOrg: string, parcelId: string;
  const P = () => `/api/v1/organizations/${orgId}`;
  const product = async (name: string, defaultUnit = 'kg', kind = 'fertilizer') =>
    (await t.http.post(`${P()}/products`).set(auth(owner)).send({ name, kind, defaultUnit }).expect(201)).body.id as string;
  const receive = (id: string, quantity: number, unit = 'kg') =>
    t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(owner)).send({ kind: 'receipt', quantity, unit });
  const balance = async (id: string) => (await t.http.get(`${P()}/stock`).set(auth(owner)).expect(200)).body.items.find((x: any) => x.productId === id);
  const activity = (lines: unknown[], extra: Record<string, unknown> = {}) =>
    t.http.post(`${P()}/parcels/${parcelId}/activities`).set(auth(owner)).send({ type: 'fertilization', startedAt: now(), products: lines, ...extra });

  beforeAll(async () => {
    t = await startApp();
    [owner, viewer, other] = await Promise.all(['iv-owner', 'iv-viewer', 'iv-other'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Αποθήκης' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Ξένο' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = ANY($1)`, [[orgId, otherOrg]]);
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: viewer.email, role: 'read_only' }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === viewer.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(viewer)).send({ token: new URL(link).hash.slice(7) }).expect(200);
    const farm = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    parcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Λόγγος', geometry: square(22.3, 37.4) }).expect(201)).body.id;
  });
  afterAll(() => t.close());

  it('starts keeping stock for a product with its first receipt', async () => {
    const id = await product('Θειικό κάλιο');
    expect(await balance(id)).toBeUndefined();
    const res = await receive(id, 50).expect(201);
    expect(res.body.product).toMatchObject({ productId: id, balance: 50, unit: 'kg', low: false, negative: false });
    expect((await balance(id)).balance).toBe(50);
  });

  it('takes recorded work out of stock, converting units', async () => {
    const id = await product('Νιτρικό αμμώνιο');
    await receive(id, 10); // 10 kg
    await activity([{ productId: id, quantity: 2500, unit: 'g' }, { productId: id, quantity: 1, unit: 'kg' }]).expect(201); // two lines, same product
    expect((await balance(id)).balance).toBe(6.5);
    const hist = (await t.http.get(`${P()}/products/${id}/stock`).set(auth(owner)).expect(200)).body;
    expect(hist.movements.map((m: any) => [m.kind, m.quantity])).toEqual([['usage', -3.5], ['receipt', 10]]);
    expect(hist.movements[0]).toMatchObject({ activityType: 'fertilization', parcelName: 'Λόγγος' });
  });

  it('leaves products without a stock book alone', async () => {
    const id = await product('Χωρίς βιβλίο');
    await activity([{ productId: id, quantity: 5, unit: 'kg' }]).expect(201);
    expect(await balance(id)).toBeUndefined();
    const n = await t.owner.query('SELECT count(*)::int AS n FROM stock_movements WHERE product_id = $1', [id]);
    expect(n.rows[0].n).toBe(0);
  });

  it('puts the stock back when work is corrected, and takes the new amount', async () => {
    const id = await product('Χαλκός', 'kg', 'crop_protection');
    await receive(id, 20);
    const a = (await activity([{ productId: id, quantity: 4, unit: 'kg' }], { type: 'spraying' }).expect(201)).body;
    expect((await balance(id)).balance).toBe(16);
    const fixed = await t.http.post(`${P()}/activities/${a.id}/corrections`).set(auth(owner))
      .send({ type: 'spraying', startedAt: a.startedAt, products: [{ productId: id, quantity: 1.5, unit: 'kg' }], reason: 'Λάθος ποσότητα' }).expect(201);
    expect((await balance(id)).balance).toBe(18.5);
    // Correcting again from the new version keeps the book right.
    await t.http.post(`${P()}/activities/${fixed.body.id}/corrections`).set(auth(owner))
      .send({ type: 'spraying', startedAt: a.startedAt, products: [{ productId: id, quantity: 2, unit: 'kg' }], reason: 'Ξανά' }).expect(201);
    expect((await balance(id)).balance).toBe(18);
  });

  it('puts the stock back when work is voided, once', async () => {
    const id = await product('Ζιζανιοκτόνο', 'l', 'crop_protection');
    await receive(id, 30, 'l');
    const a = (await activity([{ productId: id, quantity: 5000, unit: 'ml' }], { type: 'weed_control' }).expect(201)).body;
    expect((await balance(id)).balance).toBe(25);
    await t.http.post(`${P()}/activities/${a.id}/void`).set(auth(owner)).send({ reason: 'Δεν έγινε ποτέ' }).expect(200);
    expect((await balance(id)).balance).toBe(30);
    await t.http.post(`${P()}/activities/${a.id}/void`).set(auth(owner)).send({ reason: 'Ξανά' }).expect(409);
    expect((await balance(id)).balance).toBe(30);
  });

  it('never deducts twice when the phone sends the same activity again', async () => {
    const id = await product('Λίπασμα κινητού');
    await receive(id, 100);
    const op = { type: 'activity.create', opId: randomUUID(), parcelId, data: { type: 'fertilization', startedAt: now(), products: [{ productId: id, quantity: 10, unit: 'kg' }] } };
    const push = () => t.http.post(`${P()}/sync/push`).set(auth(owner)).send({ deviceId: 'p', ops: [op] }).expect(200);
    expect((await push()).body.results[0].status).toBe('applied');
    expect((await push()).body.results[0].status).toBe('duplicate');
    expect((await balance(id)).balance).toBe(90);
  });

  it('lets stock go below zero and flags it, and flags low stock', async () => {
    const id = await product('Ολίγο');
    await receive(id, 5);
    await t.http.patch(`${P()}/products/${id}`).set(auth(owner)).send({ lowStockThreshold: 3 }).expect(200);
    await activity([{ productId: id, quantity: 3, unit: 'kg' }]).expect(201);
    expect(await balance(id)).toMatchObject({ balance: 2, lowStockThreshold: 3, low: true, negative: false });
    await activity([{ productId: id, quantity: 4, unit: 'kg' }]).expect(201); // more than is left: work is never blocked
    expect(await balance(id)).toMatchObject({ balance: -2, negative: true, low: true });
  });

  it('counts the shelf: records only the difference, as an adjustment', async () => {
    const id = await product('Μέτρηση');
    await receive(id, 10);
    const res = await t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(owner)).send({ kind: 'count', quantity: 7.25, unit: 'kg', note: 'Απογραφή' }).expect(201);
    expect(res.body).toMatchObject({ changed: true, product: { balance: 7.25 } });
    const same = await t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(owner)).send({ kind: 'count', quantity: 7.25, unit: 'kg' }).expect(201);
    expect(same.body.changed).toBe(false);
    const hist = (await t.http.get(`${P()}/products/${id}/stock`).set(auth(owner))).body.movements;
    expect(hist.map((m: any) => [m.kind, m.quantity])).toEqual([['adjustment', -2.75], ['receipt', 10]]);
  });

  it('refuses units of another kind, and keeps a line it cannot convert out of the book', async () => {
    const id = await product('Λίπασμα kg');
    await t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(owner)).send({ kind: 'receipt', quantity: 5, unit: 'l' }).expect(422);
    await receive(id, 10);
    await activity([{ productId: id, quantity: 3, unit: 'l' }]).expect(201); // litres of a product kept in kg
    expect((await balance(id)).balance).toBe(10);
    const skipped = await t.owner.query(`SELECT count(*)::int AS n FROM audit_events WHERE entity_id = $1 AND action = 'usage_skipped'`, [id]);
    expect(skipped.rows[0].n).toBe(1);
    await t.http.patch(`${P()}/products/${id}`).set(auth(owner)).send({ defaultUnit: 'l' }).expect(409); // book is in mass units
    await t.http.patch(`${P()}/products/${id}`).set(auth(owner)).send({ defaultUnit: 'g' }).expect(200);
    expect((await balance(id)).balance).toBe(10000);
  });

  it('adds up activities recorded at the same moment', async () => {
    const id = await product('Ταυτόχρονα');
    await receive(id, 100);
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => activity([{ productId: id, quantity: 2, unit: 'kg' }])));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect((await balance(id)).balance).toBe(90);
  });

  it('keeps the ledger append-only', async () => {
    const id = await product('Αμετάβλητο');
    await receive(id, 1);
    await expect(t.owner.query(`UPDATE stock_movements SET qty_base = 999 WHERE product_id = $1`, [id])).rejects.toThrow(/never changed/);
    await expect(t.owner.query(`DELETE FROM stock_movements WHERE product_id = $1`, [id])).rejects.toThrow(/never changed/);
  });

  it('respects permissions and organizations', async () => {
    const id = await product('Δικαιώματα');
    await t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(viewer)).send({ kind: 'receipt', quantity: 1, unit: 'kg' }).expect(403);
    await receive(id, 3);
    await t.http.get(`${P()}/stock`).set(auth(viewer)).expect(200);
    await t.http.get(`${P()}/stock`).set(auth(other)).expect(404);
    await t.http.post(`/api/v1/organizations/${otherOrg}/products/${id}/stock-movements`).set(auth(other)).send({ kind: 'receipt', quantity: 1, unit: 'kg' }).expect(404);
    await t.http.get(`${P()}/products/${randomUUID()}/stock`).set(auth(owner)).expect(404);
    await t.http.post(`${P()}/products/${id}/stock-movements`).set(auth(owner)).send({ kind: 'receipt', quantity: -1, unit: 'kg' }).expect(400);
  });

  it('is available to the phone as a "stock" entity', async () => {
    const res = await t.http.get(`${P()}/sync/pull/stock`).set(auth(viewer)).expect(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items[0]).toMatchObject({ id: expect.any(String), unit: expect.any(String), balance: expect.any(Number) });
    await t.http.get(`${P()}/sync/pull/stock`).set(auth(other)).expect(404);
  });
});
