import { randomUUID } from 'node:crypto';
import { auth, makeUser, startApp, TestContext, TestUser } from './helpers';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('fake jpeg body '.repeat(50))]);
const PDF = (text: string) => Buffer.from(`%PDF-1.4\n% ${text}\n`);
const LON = 22.3, LAT = 37.4;
function square(lon: number, lat: number, side = 100) {
  const dLat = side / 111_000;
  const dLon = side / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { type: 'Polygon' as const, coordinates: [[[lon, lat], [lon + dLon, lat], [lon + dLon, lat + dLat], [lon, lat + dLat], [lon, lat]]] };
}
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

describe('Documents and agronomist collaboration', () => {
  let t: TestContext;
  let owner: TestUser, farmer: TestUser, agronomist: TestUser, viewer: TestUser, employee: TestUser, other: TestUser, outsider: TestUser;
  let orgId: string, otherOrg: string, parcelId: string, otherParcel: string, plantId: string;
  const P = () => `/api/v1/organizations/${orgId}`;

  async function invite(who: TestUser, role: string) {
    await t.http.post(`${P()}/invitations`).set(auth(owner)).send({ email: who.email, role }).expect(201);
    const link = t.mailer.sent.find((m) => m.to === who.email)!.acceptUrl;
    await t.http.post('/api/v1/invitations/accept').set(auth(who)).send({ token: new URL(link).hash.slice(7) }).expect(200);
  }
  const upload = (as: TestUser, fields: Record<string, string>, file: Buffer = PDF('doc'), name = 'file.pdf', path = `${P()}/documents`) => {
    let r = t.http.post(path).set(auth(as));
    for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
    return r.attach('file', file, { filename: name, contentType: 'application/pdf' });
  };

  beforeAll(async () => {
    t = await startApp();
    [owner, farmer, agronomist, viewer, employee, other, outsider] = await Promise.all(['co-owner', 'co-farmer', 'co-agro', 'co-viewer', 'co-emp', 'co-other', 'co-out'].map(makeUser));
    orgId = (await t.http.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Κτήμα Συνεργασίας' })).body.id;
    otherOrg = (await t.http.post('/api/v1/organizations').set(auth(other)).send({ name: 'Ξένο κτήμα' })).body.id;
    await t.owner.query(`UPDATE org_subscriptions SET plan_id = (SELECT id FROM subscription_plans WHERE key = 'business') WHERE org_id = ANY($1)`, [[orgId, otherOrg]]);
    await invite(farmer, 'farmer');
    await invite(agronomist, 'agronomist');
    await invite(viewer, 'read_only');
    await invite(employee, 'employee');
    const farm = (await t.http.post(`${P()}/farms`).set(auth(owner)).send({ name: 'Ελαιώνας' })).body.id;
    parcelId = (await t.http.post(`${P()}/parcels`).set(auth(owner)).send({ farmId: farm, name: 'Λόγγος', geometry: square(LON, LAT) }).expect(201)).body.id;
    const of = (await t.http.post(`/api/v1/organizations/${otherOrg}/farms`).set(auth(other)).send({ name: 'F' })).body.id;
    otherParcel = (await t.http.post(`/api/v1/organizations/${otherOrg}/parcels`).set(auth(other)).send({ farmId: of, name: 'P', geometry: square(LON + 1, LAT) }).expect(201)).body.id;
    const cat = (await t.http.get(`${P()}/crop-catalog`).set(auth(owner))).body.find((c: any) => c.key === 'olive');
    await t.http.post(`${P()}/parcels/${parcelId}/crop-seasons`).set(auth(owner)).send({ varietyId: cat.varieties[0].id, startDate: '2010-01-01', cultivatedAreaM2: 5000 }).expect(201);
    plantId = (await t.http.post(`${P()}/parcels/${parcelId}/plants`).set(auth(owner)).send({ lon: LON + 0.0003, lat: LAT + 0.0003 }).expect(201)).body.id;
  });
  afterAll(() => t.close());

  describe('documents', () => {
    let soil: any, deed: any, invoice: any;

    it('stores a document with category, tags and parcel, and serves the file back intact', async () => {
      const body = PDF('soil analysis 2026');
      const res = await upload(owner, { category: 'soil_analysis', title: 'Ανάλυση εδάφους 2026', tags: 'Έδαφος, 2026 , έδαφος', parcelId, description: 'Εργαστήριο Α' }, body, '../../analysis.pdf').expect(201);
      soil = res.body;
      expect(soil).toMatchObject({ category: 'soil_analysis', title: 'Ανάλυση εδάφους 2026', tags: ['έδαφος', '2026'], parcelId, parcelName: 'Λόγγος', version: 1, fileName: 'analysis.pdf', sensitive: false, contentType: 'application/pdf', sizeBytes: body.length });
      const file = await t.http.get(`${P()}/documents/${soil.id}/content`).set(auth(viewer)).expect(200);
      expect(Buffer.from(file.body)).toEqual(body);
      expect(file.headers['content-security-policy']).toContain('sandbox');
    });

    it('defaults the title to the file name and refuses unknown file types', async () => {
      const res = await upload(owner, {}, PDF('x'), 'Τιμολόγιο Μαΐου.pdf').expect(201);
      expect(res.body).toMatchObject({ title: 'Τιμολόγιο Μαΐου', category: 'other' });
      await upload(owner, {}, Buffer.from('MZ not a pdf'), 'virus.pdf').expect(415);
      await t.http.post(`${P()}/documents`).set(auth(owner)).field('title', 'x').expect(415);
      await upload(owner, { category: 'nonsense' }).expect(400);
    });

    it('keeps ownership, cadastral and invoice documents from people without access', async () => {
      deed = (await upload(owner, { category: 'ownership', title: 'Συμβόλαιο', parcelId }).expect(201)).body;
      invoice = (await upload(farmer, { category: 'invoice', title: 'Τιμολόγιο λιπάσματος', parcelId }).expect(201)).body;
      expect(deed.sensitive).toBe(true);

      for (const who of [viewer, agronomist]) {
        const list = (await t.http.get(`${P()}/documents`).set(auth(who)).expect(200)).body;
        expect(list.items.map((d: any) => d.category)).not.toEqual(expect.arrayContaining(['ownership']));
        expect(list.items.some((d: any) => d.sensitive)).toBe(false);
        await t.http.get(`${P()}/documents/${deed.id}`).set(auth(who)).expect(404);
        await t.http.get(`${P()}/documents/${invoice.id}/content`).set(auth(who)).expect(404);
        await t.http.get(`${P()}/documents?category=ownership`).set(auth(who)).expect(200).expect((r) => expect(r.body.items).toEqual([]));
      }
      const mine = (await t.http.get(`${P()}/documents`).set(auth(owner))).body;
      expect(mine.items.map((d: any) => d.id)).toEqual(expect.arrayContaining([deed.id, invoice.id, soil.id]));
      // The agronomist may write documents? No: the role has only document:read.
      await upload(agronomist, { title: 'x' }).expect(403);
      // And nobody without the sensitive permission can put a document in a sensitive category.
      const asEmployee = await upload(employee, { title: 'x' });
      expect(asEmployee.status).toBe(403);
    });

    it('searches by text, tag, category and parcel', async () => {
      const q = async (qs: string) => (await t.http.get(`${P()}/documents?${qs}`).set(auth(owner)).expect(200)).body;
      expect((await q('q=ανάλυση')).items.map((d: any) => d.id)).toEqual([soil.id]);
      expect((await q('q=analysis.pdf')).items.map((d: any) => d.id)).toEqual([soil.id]);
      expect((await q('tag=έδαφος')).items.map((d: any) => d.id)).toEqual([soil.id]);
      expect((await q('q=2026')).items.map((d: any) => d.id)).toContain(soil.id);
      expect((await q('category=invoice')).items.map((d: any) => d.id)).toEqual([invoice.id]);
      expect((await q(`parcelId=${parcelId}`)).total).toBeGreaterThanOrEqual(3);
      expect((await q('q=%25')).items).toEqual([]); // a percent sign is text, not a wildcard
      expect((await q('limit=1')).items).toHaveLength(1);
      await t.http.get(`${P()}/documents?limit=9999`).set(auth(owner)).expect(400);
    });

    it('keeps every version and lets the earlier ones be downloaded', async () => {
      const v2 = PDF('soil analysis corrected');
      const res = await t.http
        .post(`${P()}/documents/${soil.id}/versions`)
        .set(auth(farmer))
        .field('note', 'Διορθωμένη τιμή pH')
        .attach('file', v2, { filename: 'analysis-v2.pdf', contentType: 'application/pdf' })
        .expect(201);
      expect(res.body).toMatchObject({ id: soil.id, version: 2, fileName: 'analysis-v2.pdf', title: 'Ανάλυση εδάφους 2026' });
      const detail = (await t.http.get(`${P()}/documents/${soil.id}`).set(auth(viewer)).expect(200)).body;
      expect(detail.versions.map((v: any) => [v.version, v.fileName, v.note])).toEqual([[2, 'analysis-v2.pdf', 'Διορθωμένη τιμή pH'], [1, 'analysis.pdf', null]]);
      expect(Buffer.from((await t.http.get(`${P()}/documents/${soil.id}/content`).set(auth(viewer)).expect(200)).body)).toEqual(v2);
      expect(Buffer.from((await t.http.get(`${P()}/documents/${soil.id}/content?version=1`).set(auth(viewer)).expect(200)).body).toString()).toContain('soil analysis 2026');
      await t.http.get(`${P()}/documents/${soil.id}/content?version=9`).set(auth(viewer)).expect(404);
      await t.http.post(`${P()}/documents/${deed.id}/versions`).set(auth(employee)).attach('file', PDF('x'), 'x.pdf').expect(403);
    });

    it('never lets a recorded version be changed in the database', async () => {
      await expect(t.owner.query(`UPDATE document_versions SET note = 'x' WHERE document_id = $1`, [soil.id])).rejects.toThrow(/append-only/);
      await expect(t.owner.query(`DELETE FROM document_versions WHERE document_id = $1`, [soil.id])).rejects.toThrow(/append-only/);
    });

    it('edits details, and only people who may handle sensitive documents can move a document into those categories', async () => {
      const res = await t.http.patch(`${P()}/documents/${soil.id}`).set(auth(owner)).send({ title: 'Ανάλυση εδάφους (τελική)', tags: ['pH', 'ph', 'έδαφος'], description: null }).expect(200);
      expect(res.body).toMatchObject({ title: 'Ανάλυση εδάφους (τελική)', tags: ['ph', 'έδαφος'], description: null });
      await t.http.patch(`${P()}/documents/${soil.id}`).set(auth(employee)).send({ title: 'x' }).expect(403);
      await t.http.patch(`${P()}/documents/${soil.id}`).set(auth(owner)).send({}).expect(400);
      await t.http.patch(`${P()}/documents/${soil.id}`).set(auth(owner)).send({ category: 'invoice' }).expect(200);
      await t.http.patch(`${P()}/documents/${soil.id}`).set(auth(owner)).send({ category: 'soil_analysis' }).expect(200);
      await t.http.patch(`${P()}/documents/${deed.id}`).set(auth(viewer)).send({ title: 'x' }).expect(403);
    });

    it('ties a tree document to the tree\'s parcel and refuses other organizations\' parcels', async () => {
      const res = await upload(owner, { category: 'certification', title: 'Πιστοποιητικό δέντρου', plantId }).expect(201);
      expect(res.body).toMatchObject({ plantId, parcelId });
      const list = (await t.http.get(`${P()}/documents?plantId=${plantId}`).set(auth(owner))).body;
      expect(list.items.map((d: any) => d.id)).toEqual([res.body.id]);
      await upload(owner, { title: 'x', plantId, parcelId: randomUUID() }).expect(400);
      await t.http.patch(`${P()}/documents/${res.body.id}`).set(auth(owner)).send({ parcelId: null }).expect(409);
      await upload(owner, { title: 'x', parcelId: otherParcel }).expect(404);
      await upload(owner, { title: 'x', plantId: randomUUID() }).expect(404);
    });

    it('is invisible to other organizations', async () => {
      await t.http.get(`/api/v1/organizations/${otherOrg}/documents/${soil.id}`).set(auth(other)).expect(404);
      await t.http.get(`/api/v1/organizations/${otherOrg}/documents/${soil.id}/content`).set(auth(other)).expect(404);
      await t.http.get(`${P()}/documents`).set(auth(other)).expect(404);
      const list = (await t.http.get(`/api/v1/organizations/${otherOrg}/documents`).set(auth(other)).expect(200)).body;
      expect(list.total).toBe(0);
    });

    it('hides a removed document but keeps its record', async () => {
      const d = (await upload(owner, { title: 'Προς διαγραφή' }).expect(201)).body;
      await t.http.post(`${P()}/documents/${d.id}/remove`).set(auth(employee)).expect(403);
      await t.http.post(`${P()}/documents/${d.id}/remove`).set(auth(owner)).expect(204);
      await t.http.post(`${P()}/documents/${d.id}/remove`).set(auth(owner)).expect(204);
      await t.http.get(`${P()}/documents/${d.id}`).set(auth(owner)).expect(404);
      await t.http.post(`${P()}/documents/${d.id}/versions`).set(auth(owner)).attach('file', PDF('x'), 'x.pdf').expect(409);
      const { rows } = await t.owner.query(`SELECT status FROM documents WHERE id = $1`, [d.id]);
      expect(rows[0].status).toBe('removed');
    });

    it('records document changes in the audit log', async () => {
      const { rows } = await t.owner.query(`SELECT action FROM audit_events WHERE entity_type = 'document' AND entity_id = $1 ORDER BY at`, [soil.id]);
      expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['created', 'version_added', 'updated']));
    });

    describe('in a shared passport', () => {
      let shareId: string;
      it('shows non-sensitive documents to a recipient, never ownership, cadastral or invoice ones', async () => {
        const s = await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: outsider.email, sections: ['documents'], expiresAt: future(10) }).expect(201);
        shareId = s.body.id;
        const view = (await t.http.get(`/api/v1/shared/${shareId}/passport`).set(auth(outsider)).expect(200)).body;
        expect(view.sections).toEqual(['documents']);
        const titles = view.documents.map((d: any) => d.title);
        expect(titles).toContain('Πιστοποιητικό δέντρου');
        expect(titles).not.toContain('Συμβόλαιο');
        expect(titles).not.toContain('Τιμολόγιο λιπάσματος');
        const soilDoc = view.documents.find((d: any) => d.id === soil.id);
        const file = await t.http.get(`/api/v1/shared/${shareId}/documents/${soil.id}/content`).set(auth(outsider)).expect(200);
        expect(Buffer.from(file.body).toString()).toContain('corrected');
        expect(soilDoc.fileName).toBe('analysis-v2.pdf');
        await t.http.get(`/api/v1/shared/${shareId}/documents/${deed.id}/content`).set(auth(outsider)).expect(404);
        await t.http.get(`/api/v1/shared/${shareId}/documents/${invoice.id}/content`).set(auth(outsider)).expect(404);
        // Someone else cannot use the share.
        await t.http.get(`/api/v1/shared/${shareId}/documents/${soil.id}/content`).set(auth(viewer)).expect(404);
      });

      it('needs the documents section, and a revoked share stops working', async () => {
        const other2 = await makeUser('co-out2');
        const s2 = (await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: other2.email, sections: ['crops'] }).expect(201)).body.id;
        const view = (await t.http.get(`/api/v1/shared/${s2}/passport`).set(auth(other2)).expect(200)).body;
        expect(view.documents).toBeUndefined();
        await t.http.get(`/api/v1/shared/${s2}/documents/${soil.id}/content`).set(auth(other2)).expect(404);
        await t.http.post(`${P()}/shares/${shareId}/revoke`).set(auth(owner)).expect(200);
        await t.http.get(`/api/v1/shared/${shareId}/documents/${soil.id}/content`).set(auth(outsider)).expect(404);
      });

      it('lists sensitive documents in a member passport only for people who may see them', async () => {
        const asOwner = (await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(owner)).expect(200)).body;
        expect(asOwner.documents.map((d: any) => d.title)).toEqual(expect.arrayContaining(['Συμβόλαιο', 'Τιμολόγιο λιπάσματος']));
        const asAgronomist = (await t.http.get(`${P()}/parcels/${parcelId}/passport`).set(auth(agronomist)).expect(200)).body;
        expect(asAgronomist.documents.map((d: any) => d.title)).not.toContain('Συμβόλαιο');
        expect(asAgronomist.documents.length).toBeGreaterThan(0);
      });
    });
  });

  describe('agronomist advice', () => {
    let advice: any;

    it('lets an agronomist write advice for a parcel, and nobody else', async () => {
      const input = { parcelId, title: 'Ψεκασμός με χαλκό', body: 'Πριν τη βροχή, δοσολογία 300 γρ./100 λτ.', priority: 'urgent', dueDate: day(5) };
      for (const who of [farmer, viewer, employee]) await t.http.post(`${P()}/advice`).set(auth(who)).send(input).expect(403);
      const res = await t.http.post(`${P()}/advice`).set(auth(agronomist)).send(input).expect(201);
      advice = res.body;
      expect(advice).toMatchObject({ parcelId, parcelName: 'Λόγγος', title: 'Ψεκασμός με χαλκό', priority: 'urgent', status: 'open', dueDate: day(5), taskId: null, comments: 0 });
      expect(advice.authorName).toBeTruthy();
    });

    it('validates input and the parcel', async () => {
      const ok = { parcelId, title: 'Τ', body: 'Κ' };
      await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ ...ok, title: '' }).expect(400);
      await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ ...ok, priority: 'asap' }).expect(400);
      await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ ...ok, extra: 1 }).expect(400);
      await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ ...ok, parcelId: otherParcel }).expect(404);
    });

    it('is a Business-plan feature to write, but still readable after a downgrade', async () => {
      const f = (await t.http.post('/api/v1/organizations').set(auth(outsider)).send({ name: 'Μικρό' })).body.id;
      const farm = (await t.http.post(`/api/v1/organizations/${f}/farms`).set(auth(outsider)).send({ name: 'F' })).body.id;
      const p = (await t.http.post(`/api/v1/organizations/${f}/parcels`).set(auth(outsider)).send({ farmId: farm, name: 'P', geometry: square(LON + 2, LAT) })).body.id;
      const res = await t.http.post(`/api/v1/organizations/${f}/advice`).set(auth(outsider)).send({ parcelId: p, title: 'T', body: 'B' }).expect(403);
      expect(res.body).toMatchObject({ code: 'plan_feature', feature: 'collaboration' });
      await t.http.get(`/api/v1/organizations/${f}/advice`).set(auth(outsider)).expect(200);
    });

    it('shows advice to the whole team, urgent first', async () => {
      await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ parcelId, title: 'Γενική παρατήρηση', body: 'Καλή εικόνα.' }).expect(201);
      for (const who of [farmer, viewer, employee, agronomist, owner]) {
        const list = (await t.http.get(`${P()}/advice?active=true`).set(auth(who)).expect(200)).body.items;
        expect(list[0].id).toBe(advice.id);
        expect(list.map((a: any) => a.priority)).toEqual(['urgent', 'info']);
      }
      const byParcel = (await t.http.get(`${P()}/advice?parcelId=${parcelId}`).set(auth(farmer))).body.items;
      expect(byParcel).toHaveLength(2);
      await t.http.get(`/api/v1/organizations/${otherOrg}/advice/${advice.id}`).set(auth(other)).expect(404);
    });

    it('holds a conversation between the farm and the agronomist', async () => {
      await t.http.post(`${P()}/advice/${advice.id}/messages`).set(auth(farmer)).send({ body: 'Μπορούμε να το κάνουμε Πέμπτη;' }).expect(201);
      const res = await t.http.post(`${P()}/advice/${advice.id}/messages`).set(auth(agronomist)).send({ body: 'Ναι, αρκεί να μην βρέξει.' }).expect(201);
      expect(res.body.messages.map((m: any) => [m.kind, m.body])).toEqual([['comment', 'Μπορούμε να το κάνουμε Πέμπτη;'], ['comment', 'Ναι, αρκεί να μην βρέξει.']]);
      await t.http.post(`${P()}/advice/${advice.id}/messages`).set(auth(viewer)).send({ body: 'x' }).expect(403);
      await t.http.post(`${P()}/advice/${advice.id}/messages`).set(auth(farmer)).send({ body: '' }).expect(400);
      const detail = (await t.http.get(`${P()}/advice/${advice.id}`).set(auth(viewer)).expect(200)).body;
      expect(detail.comments).toBe(2);
      expect(detail.messages).toHaveLength(2);
    });

    it('turns advice into planned work for the parcel, once', async () => {
      await t.http.post(`${P()}/advice/${advice.id}/task`).set(auth(viewer)).send({}).expect(403);
      const res = await t.http.post(`${P()}/advice/${advice.id}/task`).set(auth(farmer)).send({ remindDaysBefore: 2 }).expect(201);
      expect(res.body.task).toMatchObject({ title: 'Ψεκασμός με χαλκό', parcelId, dueDate: day(5), remindDaysBefore: 2, status: 'open' });
      expect(res.body.advice).toMatchObject({ status: 'acknowledged', taskId: res.body.task.id });
      const again = await t.http.post(`${P()}/advice/${advice.id}/task`).set(auth(farmer)).send({}).expect(409);
      expect(again.body.code).toBe('advice_has_task');
      const tasks = (await t.http.get(`${P()}/tasks`).set(auth(farmer)).expect(200)).body;
      expect((tasks.items ?? tasks).some((x: any) => x.id === res.body.task.id)).toBe(true);
      const detail = (await t.http.get(`${P()}/advice/${advice.id}`).set(auth(farmer))).body;
      expect(detail.messages.map((m: any) => m.kind)).toEqual(['comment', 'comment', 'status', 'comment']);
    });

    it('needs a due date to plan the work', async () => {
      const a = (await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ parcelId, title: 'Χωρίς ημερομηνία', body: 'x' }).expect(201)).body;
      const res = await t.http.post(`${P()}/advice/${a.id}/task`).set(auth(farmer)).send({}).expect(400);
      expect(res.body.code).toBe('due_date_required');
      await t.http.post(`${P()}/advice/${a.id}/task`).set(auth(farmer)).send({ dueDate: day(3) }).expect(201);
    });

    it('lets the farm complete or decline advice with a note, and records it', async () => {
      const done = await t.http.post(`${P()}/advice/${advice.id}/status`).set(auth(farmer)).send({ status: 'done', note: 'Έγινε Πέμπτη' }).expect(200);
      expect(done.body).toMatchObject({ status: 'done' });
      expect(done.body.closedAt).toBeTruthy();
      expect(done.body.messages.at(-1)).toMatchObject({ kind: 'status', status: 'done', body: 'Έγινε Πέμπτη' });
      const again = await t.http.post(`${P()}/advice/${advice.id}/status`).set(auth(farmer)).send({ status: 'declined' }).expect(409);
      expect(again.body.code).toBe('advice_closed');
      await t.http.patch(`${P()}/advice/${advice.id}`).set(auth(agronomist)).send({ title: 'x' }).expect(409);
      await t.http.post(`${P()}/advice/${advice.id}/status`).set(auth(viewer)).send({ status: 'done' }).expect(403);
      await t.http.post(`${P()}/advice/${advice.id}/status`).set(auth(farmer)).send({ status: 'open' }).expect(400);

      const b = (await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ parcelId, title: 'Άλλη συμβουλή', body: 'x' }).expect(201)).body;
      const ack = await t.http.post(`${P()}/advice/${b.id}/status`).set(auth(employee)).send({ status: 'acknowledged' }).expect(200);
      expect(ack.body.status).toBe('acknowledged');
      await t.http.post(`${P()}/advice/${b.id}/status`).set(auth(employee)).send({ status: 'acknowledged' }).expect(409);
      const dec = await t.http.post(`${P()}/advice/${b.id}/status`).set(auth(farmer)).send({ status: 'declined', note: 'Δεν χρειάζεται' }).expect(200);
      expect(dec.body.status).toBe('declined');
      const closed = (await t.http.get(`${P()}/advice?active=false`).set(auth(farmer))).body.items.map((x: any) => x.id);
      expect(closed).toEqual(expect.arrayContaining([advice.id, b.id]));
    });

    it('lets only the author or a manager edit and withdraw', async () => {
      const mine = (await t.http.post(`${P()}/advice`).set(auth(agronomist)).send({ parcelId, title: 'Προσωρινή', body: 'x' }).expect(201)).body;
      const edited = await t.http.patch(`${P()}/advice/${mine.id}`).set(auth(agronomist)).send({ title: 'Διορθωμένη', priority: 'important', dueDate: day(9) }).expect(200);
      expect(edited.body).toMatchObject({ title: 'Διορθωμένη', priority: 'important', dueDate: day(9) });
      await t.http.patch(`${P()}/advice/${mine.id}`).set(auth(farmer)).send({ title: 'x' }).expect(403);
      const second = await makeUser('co-agro2');
      await invite(second, 'agronomist');
      const nope = await t.http.patch(`${P()}/advice/${mine.id}`).set(auth(second)).send({ title: 'x' }).expect(403);
      expect(nope.body.code).toBe('advice_not_yours');
      await t.http.post(`${P()}/advice/${mine.id}/status`).set(auth(farmer)).send({ status: 'withdrawn' }).expect(403);
      await t.http.post(`${P()}/advice/${mine.id}/status`).set(auth(second)).send({ status: 'withdrawn' }).expect(403);
      const w = await t.http.post(`${P()}/advice/${mine.id}/status`).set(auth(owner)).send({ status: 'withdrawn', note: 'Ξεπεράστηκε' }).expect(200);
      expect(w.body.status).toBe('withdrawn');
      await t.http.post(`${P()}/advice/${mine.id}/messages`).set(auth(farmer)).send({ body: 'x' }).expect(409);
    });

    it('keeps the conversation append-only', async () => {
      await expect(t.owner.query(`UPDATE advice_messages SET body = 'x'`)).rejects.toThrow(/append-only/);
      await expect(t.owner.query(`DELETE FROM advice_messages`)).rejects.toThrow(/append-only/);
    });
  });

  describe('passport PDF', () => {
    const isPdf = (r: any) => {
      expect(r.headers['content-type']).toContain('application/pdf');
      expect(r.headers['cache-control']).toContain('no-store');
      expect(Buffer.from(r.body).subarray(0, 5).toString()).toBe('%PDF-');
      expect(Buffer.from(r.body).length).toBeGreaterThan(2000);
    };
    const pdf = (path: string, as: TestUser) => t.http.get(path).set(auth(as)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

    it('exports the passport as a PDF in Greek or English', async () => {
      const el = await pdf(`${P()}/parcels/${parcelId}/passport.pdf`, owner).expect(200);
      isPdf(el);
      expect(el.headers['content-disposition']).toContain('attachment');
      const en = await pdf(`${P()}/parcels/${parcelId}/passport.pdf?lang=en`, farmer).expect(200);
      isPdf(en);
      await t.http.get(`${P()}/parcels/${parcelId}/passport.pdf?lang=fr`).set(auth(owner)).expect(400);
      await t.http.get(`${P()}/parcels/${randomUUID()}/passport.pdf`).set(auth(owner)).expect(404);
    });

    it('is closed to people outside the organization', async () => {
      await t.http.get(`${P()}/parcels/${parcelId}/passport.pdf`).set(auth(other)).expect(404);
      await t.http.get(`/api/v1/organizations/${otherOrg}/parcels/${parcelId}/passport.pdf`).set(auth(other)).expect(404);
    });

    it('exports a shared passport for its recipient only, and only while the share lives', async () => {
      const rec = await makeUser('co-pdf');
      const sid = (await t.http.post(`${P()}/parcels/${parcelId}/shares`).set(auth(owner)).send({ email: rec.email, sections: ['crops', 'documents'] }).expect(201)).body.id;
      isPdf(await pdf(`/api/v1/shared/${sid}/passport.pdf`, rec).expect(200));
      await t.http.get(`/api/v1/shared/${sid}/passport.pdf`).set(auth(viewer)).expect(404);
      await t.http.post(`${P()}/shares/${sid}/revoke`).set(auth(owner)).expect(200);
      await t.http.get(`/api/v1/shared/${sid}/passport.pdf`).set(auth(rec)).expect(404);
    });
  });

  describe('permissions', () => {
    it('gives the new permissions to the intended roles only', async () => {
      const { rows } = await t.owner.query(
        `SELECT r.key AS role, array_agg(rp.permission_key ORDER BY rp.permission_key) AS perms
         FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
         WHERE r.org_id IS NULL AND rp.permission_key IN ('document:sensitive', 'advice:write') GROUP BY r.key`,
      );
      const by = Object.fromEntries(rows.map((r) => [r.role, r.perms]));
      expect(by).toEqual({
        owner: ['advice:write', 'document:sensitive'],
        farm_manager: ['advice:write', 'document:sensitive'],
        farmer: ['document:sensitive'],
        agronomist: ['advice:write'],
      });
    });
  });
});
