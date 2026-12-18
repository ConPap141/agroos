import PDFDocument from 'pdfkit';
import { join } from 'node:path';
import { formatArea } from '@agroos/shared';

export type PdfLang = 'el' | 'en';

const FONT = join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans.ttf');
const FONT_BOLD = join(__dirname, '..', '..', 'assets', 'fonts', 'DejaVuSans-Bold.ttf');

const L = {
  title: { el: 'Ψηφιακό Διαβατήριο Αγροτεμαχίου', en: 'Digital Field Passport' },
  generated: { el: 'Δημιουργήθηκε', en: 'Generated' },
  sharedBy: { el: 'Κοινοποιήθηκε από', en: 'Shared by' },
  overview: { el: 'Επισκόπηση', en: 'Overview' },
  organization: { el: 'Οργανισμός', en: 'Organization' },
  farm: { el: 'Εκμετάλλευση', en: 'Farm' },
  code: { el: 'Κωδικός', en: 'Code' },
  area: { el: 'Έκταση', en: 'Area' },
  perimeter: { el: 'Περίμετρος', en: 'Perimeter' },
  notes: { el: 'Σημειώσεις', en: 'Notes' },
  cadastre: { el: 'Κτηματολόγιο και όρια', en: 'Cadastre and boundary' },
  boundary: { el: 'Όριο', en: 'Boundary' },
  version: { el: 'έκδοση', en: 'version' },
  source: { el: 'Πηγή', en: 'Source' },
  verification: { el: 'Επαλήθευση', en: 'Verification' },
  accuracy: { el: 'Ακρίβεια', en: 'Accuracy' },
  noCadastre: { el: 'Δεν υπάρχουν συνδεδεμένες κτηματολογικές αναφορές.', en: 'No cadastral references are linked.' },
  crops: { el: 'Καλλιέργειες', en: 'Crops' },
  current: { el: 'Τρέχουσες', en: 'Current' },
  history: { el: 'Ιστορικό', en: 'History' },
  none: { el: 'Καμία', en: 'None' },
  from: { el: 'από', en: 'from' },
  until: { el: 'έως', en: 'until' },
  trees: { el: 'Δέντρα', en: 'Trees' },
  treesTotal: { el: 'Καταχωρισμένα δέντρα', en: 'Registered trees' },
  removedTrees: { el: 'Αφαιρεθέντα', en: 'Removed' },
  health: { el: 'Κατάσταση υγείας', en: 'Health' },
  varieties: { el: 'Ποικιλίες', en: 'Varieties' },
  lastCheck: { el: 'Τελευταίος έλεγχος υγείας', en: 'Last health check' },
  activities: { el: 'Εργασίες', en: 'Work' },
  recentWork: { el: 'Πρόσφατες εργασίες', en: 'Recent work' },
  total: { el: 'Σύνολο', en: 'Total' },
  phi: { el: 'Ενεργά διαστήματα πριν τη συγκομιδή', en: 'Active pre-harvest intervals' },
  production: { el: 'Παραγωγή', en: 'Production' },
  perTree: { el: 'ανά δέντρο', en: 'per tree' },
  harvests: { el: 'συγκομιδές', en: 'harvests' },
  costs: { el: 'Κόστη', en: 'Costs' },
  work: { el: 'Εργασία', en: 'Work' },
  products: { el: 'Προϊόντα', en: 'Products' },
  documents: { el: 'Έγγραφα', en: 'Documents' },
  timeline: { el: 'Χρονολόγιο', en: 'Timeline' },
  moreEntries: { el: 'Εμφανίζονται οι πιο πρόσφατες εγγραφές.', en: 'The most recent entries are shown.' },
  page: { el: 'Σελίδα', en: 'Page' },
  of: { el: 'από', en: 'of' },
  footer: { el: 'Το διαβατήριο συντάσσεται από τα ζωντανά δεδομένα του AgroOS.', en: 'This passport is assembled from live AgroOS data.' },
  sensitive: { el: 'Ευαίσθητο', en: 'Sensitive' },
} as const;

const ACTIVITY: Record<string, { el: string; en: string }> = {
  spraying: { el: 'Ψεκασμός', en: 'Spraying' },
  fertilization: { el: 'Λίπανση', en: 'Fertilization' },
  irrigation: { el: 'Άρδευση', en: 'Irrigation' },
  pruning: { el: 'Κλάδεμα', en: 'Pruning' },
  harvesting: { el: 'Συγκομιδή', en: 'Harvesting' },
  planting: { el: 'Φύτευση', en: 'Planting' },
  weed_control: { el: 'Ζιζανιοκτονία', en: 'Weed control' },
  pest_management: { el: 'Αντιμετώπιση εχθρών', en: 'Pest management' },
  disease_management: { el: 'Αντιμετώπιση ασθενειών', en: 'Disease management' },
  soil_preparation: { el: 'Προετοιμασία εδάφους', en: 'Soil preparation' },
  machinery: { el: 'Μηχανήματα', en: 'Machinery' },
  other: { el: 'Άλλη εργασία', en: 'Other work' },
};
const HEALTH: Record<string, { el: string; en: string }> = {
  healthy: { el: 'Υγιή', en: 'Healthy' },
  attention: { el: 'Θέλουν προσοχή', en: 'Need attention' },
  sick: { el: 'Άρρωστα', en: 'Sick' },
  dead: { el: 'Νεκρά', en: 'Dead' },
  unknown: { el: 'Άγνωστη', en: 'Unknown' },
};
const VERIFICATION: Record<string, { el: string; en: string }> = {
  unverified: { el: 'Μη επαληθευμένο', en: 'Unverified' },
  verified_by_user: { el: 'Επαληθευμένο από τον χρήστη', en: 'Verified by the user' },
  verified_official: { el: 'Επαληθευμένο από επίσημη πηγή', en: 'Officially verified' },
};
const SOURCE: Record<string, { el: string; en: string }> = {
  drawn: { el: 'Σχεδιασμένο στον χάρτη', en: 'Drawn on the map' },
  gps_walk: { el: 'Περπάτημα με GPS', en: 'GPS walk' },
  uploaded_file: { el: 'Αρχείο ορίων', en: 'Boundary file' },
  user_provided: { el: 'Από τον χρήστη', en: 'Provided by the user' },
  user_document: { el: 'Από έγγραφο του χρήστη', en: 'From a user document' },
  official_api: { el: 'Επίσημο API', en: 'Official API' },
  cadastre_official: { el: 'Επίσημο κτηματολόγιο', en: 'Official cadastre' },
};
const DOC_CATEGORY: Record<string, { el: string; en: string }> = {
  ownership: { el: 'Ιδιοκτησία', en: 'Ownership' },
  cadastral: { el: 'Κτηματολογικό', en: 'Cadastral' },
  invoice: { el: 'Τιμολόγιο', en: 'Invoice' },
  soil_analysis: { el: 'Ανάλυση εδάφους', en: 'Soil analysis' },
  certification: { el: 'Πιστοποιητικό', en: 'Certification' },
  report: { el: 'Έκθεση', en: 'Report' },
  map: { el: 'Χάρτης', en: 'Map' },
  other: { el: 'Άλλο', en: 'Other' },
};
const TIMELINE: Record<string, { el: string; en: string }> = {
  parcel_created: { el: 'Δημιουργία αγροτεμαχίου', en: 'Parcel created' },
  boundary_created: { el: 'Καταγραφή ορίων', en: 'Boundary recorded' },
  boundary_changed: { el: 'Αλλαγή ορίων', en: 'Boundary changed' },
  cadastre_linked: { el: 'Σύνδεση κτηματολογικής αναφοράς', en: 'Cadastral reference linked' },
  cadastre_ended: { el: 'Λήξη κτηματολογικής αναφοράς', en: 'Cadastral reference ended' },
  crop_started: { el: 'Έναρξη καλλιέργειας', en: 'Crop started' },
  crop_ended: { el: 'Λήξη καλλιέργειας', en: 'Crop ended' },
  activity: { el: 'Εργασία', en: 'Work' },
};

const t = (k: keyof typeof L, lang: PdfLang) => L[k][lang];
const pick = (m: Record<string, { el: string; en: string }>, key: string | null | undefined, lang: PdfLang) => (key ? (m[key]?.[lang] ?? key) : '');
const dateOf = (v: unknown, lang: PdfLang) => {
  if (!v) return '';
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return String(v);
  const [y, m, d] = s.split('-');
  return lang === 'el' ? `${d}/${m}/${y}` : `${d}/${m}/${y}`;
};
const num = (n: number, lang: PdfLang, digits = 2) => new Intl.NumberFormat(lang === 'el' ? 'el-GR' : 'en-GB', { maximumFractionDigits: digits }).format(n);
const money = (minor: number, currency: string, lang: PdfLang) => new Intl.NumberFormat(lang === 'el' ? 'el-GR' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
const species = (c: { speciesEl?: string | null; speciesEn?: string | null; varietyName?: string | null }, lang: PdfLang) =>
  [lang === 'el' ? c.speciesEl : (c.speciesEn ?? c.speciesEl), c.varietyName].filter(Boolean).join(' · ');

/** The passport object as the API returns it (sections that are not included are undefined). */
export type PassportView = Record<string, any>;

/**
 * Renders a passport as a PDF. Only the sections present in the passport are drawn, so a shared passport
 * never prints more than its recipient may see. Greek and English share one font (DejaVu Sans, bundled).
 */
export function renderPassportPdf(p: PassportView, lang: PdfLang, opts: { sharedBy?: string } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 54, bottom: 60, left: 50, right: 50 },
      bufferPages: true,
      info: { Title: `${t('title', lang)} – ${p.parcel.name}`, Author: p.organization.name, Producer: 'AgroOS', Creator: 'AgroOS' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.registerFont('r', FONT);
    doc.registerFont('b', FONT_BOLD);

    const GREEN = '#2f6b3a';
    const GREY = '#5b6258';
    const W = doc.page.width - 100;

    const need = (h: number) => {
      if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
    };
    const h2 = (text: string) => {
      need(60);
      doc.moveDown(0.8);
      doc.font('b').fontSize(13).fillColor(GREEN).text(text);
      const y = doc.y + 2;
      doc.moveTo(50, y).lineTo(50 + W, y).lineWidth(0.8).strokeColor(GREEN).stroke();
      doc.moveDown(0.4);
      doc.font('r').fontSize(10).fillColor('#1d221b');
    };
    const para = (text: string, o: { color?: string; bold?: boolean; size?: number } = {}) => {
      need(16);
      doc.font(o.bold ? 'b' : 'r').fontSize(o.size ?? 10).fillColor(o.color ?? '#1d221b').text(text, { width: W });
    };
    const kv = (k: string, v: string | number | null | undefined) => {
      if (v === null || v === undefined || v === '') return;
      need(16);
      const y = doc.y;
      doc.font('r').fontSize(10).fillColor(GREY).text(k, 50, y, { width: 150 });
      doc.font('r').fillColor('#1d221b').text(String(v), 205, y, { width: W - 155 });
      doc.x = 50;
    };
    const bullet = (text: string, sub?: string) => {
      need(sub ? 30 : 16);
      doc.font('r').fontSize(10).fillColor('#1d221b').text(`•  ${text}`, 58, doc.y, { width: W - 8 });
      if (sub) doc.font('r').fontSize(9).fillColor(GREY).text(sub, 70, doc.y, { width: W - 20 });
      doc.x = 50;
    };

    // ----- header -----
    doc.font('b').fontSize(10).fillColor(GREEN).text('AgroOS', { continued: false });
    doc.font('b').fontSize(20).fillColor('#1d221b').text(t('title', lang));
    doc.font('b').fontSize(15).fillColor(GREEN).text(p.parcel.name);
    doc.font('r').fontSize(9).fillColor(GREY).text(
      `${t('generated', lang)}: ${dateOf(p.generatedAt, lang)}${opts.sharedBy ? `  ·  ${t('sharedBy', lang)}: ${opts.sharedBy}` : ''}`,
    );

    h2(t('overview', lang));
    kv(t('organization', lang), p.organization.name);
    kv(t('farm', lang), p.parcel.farmName);
    kv(t('code', lang), p.parcel.code);
    kv(t('area', lang), `${formatArea(p.parcel.areaM2, 'stremma', lang)}  (${formatArea(p.parcel.areaM2, 'm2', lang)})`);
    kv(t('perimeter', lang), `${num(p.parcel.perimeterM, lang, 0)} m`);
    if (p.notes) {
      doc.moveDown(0.3);
      kv(t('notes', lang), p.notes);
    }

    // ----- cadastre -----
    if (p.cadastre) {
      h2(t('cadastre', lang));
      if (!p.cadastre.references.length) para(t('noCadastre', lang), { color: GREY });
      for (const r of p.cadastre.references) {
        bullet(`${r.nationalRef}${r.municipality ? ` – ${r.municipality}` : ''}`, [pick(VERIFICATION, r.verificationStatus, lang), r.description].filter(Boolean).join(' · '));
      }
      const b = p.cadastre.boundary;
      doc.moveDown(0.3);
      kv(t('boundary', lang), `${t('version', lang)} ${b.version}/${b.versionCount}`);
      kv(t('source', lang), pick(SOURCE, b.source, lang));
      kv(t('verification', lang), pick(VERIFICATION, b.verificationStatus, lang));
      if (b.accuracyM != null) kv(t('accuracy', lang), `±${num(b.accuracyM, lang, 1)} m`);
    }

    // ----- crops -----
    if (p.crops) {
      h2(t('crops', lang));
      para(t('current', lang), { bold: true });
      if (!p.crops.current.length) para(t('none', lang), { color: GREY });
      for (const s of p.crops.current) {
        bullet(species(s, lang), `${t('from', lang)} ${dateOf(s.startDate, lang)} · ${formatArea(s.cultivatedAreaM2, 'stremma', lang)}`);
      }
      if (p.crops.history.length) {
        doc.moveDown(0.4);
        para(t('history', lang), { bold: true });
        for (const s of p.crops.history) {
          bullet(species(s, lang), `${dateOf(s.startDate, lang)} – ${dateOf(s.endDate, lang)} · ${formatArea(s.cultivatedAreaM2, 'stremma', lang)}`);
        }
      }
    }

    // ----- trees -----
    if (p.trees) {
      h2(t('trees', lang));
      kv(t('treesTotal', lang), p.trees.total);
      if (p.trees.removed) kv(t('removedTrees', lang), p.trees.removed);
      kv(
        t('health', lang),
        Object.entries(p.trees.health as Record<string, number>)
          .filter(([, n]) => n > 0)
          .map(([k, n]) => `${pick(HEALTH, k, lang)}: ${n}`)
          .join(' · '),
      );
      if (p.trees.varieties.length) kv(t('varieties', lang), p.trees.varieties.map((v: any) => `${species(v, lang) || '–'}: ${v.count}`).join(' · '));
      if (p.trees.lastHealthCheck) kv(t('lastCheck', lang), dateOf(p.trees.lastHealthCheck, lang));
    }

    // ----- activities -----
    if (p.activities) {
      h2(t('activities', lang));
      kv(t('total', lang), p.activities.total);
      if (p.activities.byType.length) {
        para(p.activities.byType.map((x: any) => `${pick(ACTIVITY, x.type, lang)}: ${x.count}`).join(' · '), { color: GREY, size: 9 });
      }
      if (p.activities.phiActive.length) {
        doc.moveDown(0.4);
        para(t('phi', lang), { bold: true });
        for (const x of p.activities.phiActive) bullet(`${x.productName}${x.authorizationNumber ? ` (${x.authorizationNumber})` : ''}`, `${dateOf(x.appliedOn, lang)} → ${dateOf(x.until, lang)}`);
      }
      if (p.activities.recent.length) {
        doc.moveDown(0.4);
        para(t('recentWork', lang), { bold: true });
        for (const a of p.activities.recent) {
          const label = a.type === 'other' && a.customType ? a.customType : pick(ACTIVITY, a.type, lang);
          const products = a.products.map((x: any) => `${x.productName} ${num(x.quantity, lang, 3)} ${x.unit}`).join(', ');
          const harvest = a.harvest ? `${num(a.harvest.quantity, lang, 2)} ${a.harvest.unit}` : '';
          bullet(`${dateOf(a.startedAt, lang)}  ${label}`, [products, harvest, a.notes].filter(Boolean).join(' · ') || undefined);
        }
      }
    }

    // ----- production -----
    if (p.production && p.production.byYear.length) {
      h2(t('production', lang));
      for (const y of [...p.production.byYear].sort((a: any, b: any) => b.year - a.year)) {
        bullet(
          `${y.year}  ${species(y, lang)}: ${num(y.quantity, lang, 1)} ${y.unit}`,
          `${y.harvests} ${t('harvests', lang)}${y.perTree != null ? ` · ${num(y.perTree, lang, 1)} kg ${t('perTree', lang)}` : ''}`,
        );
      }
    }

    // ----- costs -----
    if (p.costs && p.costs.byYear.length) {
      h2(t('costs', lang));
      for (const y of p.costs.byYear) {
        bullet(`${y.year}: ${money(y.totalMinor, y.currency, lang)}`, `${t('work', lang)} ${money(y.workMinor, y.currency, lang)} · ${t('products', lang)} ${money(y.productsMinor, y.currency, lang)}`);
      }
    }

    // ----- documents -----
    if (p.documents && p.documents.length) {
      h2(t('documents', lang));
      for (const d of p.documents) {
        bullet(
          `${d.title}${d.sensitive ? `  [${t('sensitive', lang)}]` : ''}`,
          [pick(DOC_CATEGORY, d.category, lang), d.fileName, `v${d.version}`, dateOf(d.uploadedAt, lang)].filter(Boolean).join(' · '),
        );
      }
    }

    // ----- timeline -----
    if (p.timeline && p.timeline.items.length) {
      h2(t('timeline', lang));
      for (const e of p.timeline.items.slice(0, 80)) {
        const label =
          e.type === 'activity'
            ? pick(ACTIVITY, e.data.activityType, lang)
            : e.type.startsWith('trees_')
              ? `${t('trees', lang)}: ${e.type.slice(6)} (${e.data.count})`
              : pick(TIMELINE, e.type, lang) || e.type;
        const extra = e.data?.nationalRef ?? (e.data?.speciesEl ? species(e.data, lang) : '');
        bullet(`${dateOf(e.day, lang)}  ${label}${extra ? ` – ${extra}` : ''}`);
      }
      if (p.timeline.truncated || p.timeline.items.length > 80) para(t('moreEntries', lang), { color: GREY, size: 9 });
    }

    // ----- footer on every page -----
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const y = doc.page.height - 40;
      doc.page.margins.bottom = 0;
      doc.font('r').fontSize(8).fillColor(GREY).text(t('footer', lang), 50, y, { width: W - 90, lineBreak: false });
      doc.text(`${t('page', lang)} ${i + 1} ${t('of', lang)} ${range.count}`, 50 + W - 90, y, { width: 90, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
