import { publicConfig } from './config';
import { getSupabase } from './supabase';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Full error body, e.g. `reason` for invalid geometry or `report` for imports. */
    readonly body: Record<string, any> = {},
  ) {
    super(message);
  }
}

export async function authHeader(): Promise<Record<string, string>> {
  const { data } = await getSupabase().auth.getSession();
  return data.session ? { Authorization: `Bearer ${data.session.access_token}` } : {};
}

/** Downloads a file from the API (e.g. an export) and saves it in the browser. */
export async function download(path: string): Promise<void> {
  const res = await fetch(`${publicConfig.apiUrl}${path}`, { headers: await authHeader() });
  if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
  const disposition = res.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const name = (encoded ? decodeURIComponent(encoded) : /filename="([^"]+)"/.exec(disposition)?.[1]) ?? 'download';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Uploads one file as multipart/form-data (photos, documents). */
export async function uploadFile<T>(path: string, file: Blob, fileName: string, fields: Record<string, string> = {}): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append('file', file, fileName);
  const res = await fetch(`${publicConfig.apiUrl}${path}`, { method: 'POST', headers: await authHeader(), body: form });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, typeof json.code === 'string' ? json.code : `http_${res.status}`, json.message ?? res.statusText, json);
  return json as T;
}

/** Fetches a private file (needs the access token) and returns an object URL for <img> or download. */
export async function fileUrl(path: string): Promise<string> {
  const res = await fetch(`${publicConfig.apiUrl}${path}`, { headers: await authHeader() });
  if (!res.ok) throw new ApiError(res.status, `http_${res.status}`, res.statusText);
  return URL.createObjectURL(await res.blob());
}

/** Calls the AgroOS API with the current access token. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { data } = await getSupabase().auth.getSession();
  const token = data.session?.access_token;
  const res = await fetch(`${publicConfig.apiUrl}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = typeof json.code === 'string' ? json.code : `http_${res.status}`;
    // The account uses two-step verification and this session has not done the second step.
    if (res.status === 401 && code === 'mfa_required' && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      const here = window.location.pathname + window.location.search + window.location.hash;
      window.location.assign(`/login/mfa?next=${encodeURIComponent(here)}`);
    }
    const message = typeof json.message === 'string' ? json.message : res.statusText;
    throw new ApiError(res.status, code, message, json);
  }
  return json as T;
}

// Response shapes (mirror apps/api).
export interface Me {
  id: string;
  email: string;
  fullName: string | null;
  locale: 'el' | 'en';
  areaUnit: 'm2' | 'ha' | 'stremma';
  mfa: boolean;
}

export interface Organization {
  id: string;
  name: string;
  taxId: string | null;
  countryCode: string;
  defaultCurrency: string;
  defaultLocale: 'el' | 'en';
  myRole: string;
}

export interface Member {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  role: string;
  status: 'active' | 'suspended';
  joinedAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  expired: boolean;
}

export interface Entitlements {
  plan: string;
  status: string;
  limits: Record<string, number | null>;
  features: Record<string, boolean>;
}

export interface RoleInfo {
  key: string;
  permissions: string[];
}

export type PolygonGeometry =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

export interface Farm {
  id: string;
  name: string;
  region: string | null;
  status: 'active' | 'archived';
  parcelCount: number;
  totalAreaM2: number;
}

export interface Parcel {
  id: string;
  farmId: string;
  farmName: string;
  code: string | null;
  name: string;
  notes: string | null;
  status: 'active' | 'archived';
  areaM2: number;
  perimeterM: number;
  boundary: { id: string; version: number; source: string; accuracyM: number | null; verificationStatus: string };
  labelPoint: [number, number];
  bbox: [number, number, number, number];
  overlaps?: { parcelId: string; name: string; overlapM2: number }[];
}

export interface ParcelDetail extends Parcel {
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
  cadastralReferences: {
    linkId: string;
    nationalRef: string;
    municipality: string | null;
    source: string;
    verificationStatus: string;
    linkedSince: string;
  }[];
}

export interface BoundaryVersion {
  id: string;
  version: number;
  isCurrent: boolean;
  areaM2: number;
  perimeterM: number;
  source: string;
  accuracyM: number | null;
  note: string | null;
  createdAt: string;
  createdBy: string;
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
}

export interface ParcelFeatureCollection {
  type: 'FeatureCollection';
  features: {
    type: 'Feature';
    id: string;
    properties: { id: string; name: string; code: string | null; farmId: string; farmName: string; areaM2: number; label?: string };
    geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
  }[];
}

export interface CropVariety {
  id: string;
  speciesEl: string;
  speciesEn: string;
  scientificName: string | null;
  varietyName: string | null;
  custom: boolean;
}

export interface CropCategory {
  id: string;
  key: string;
  nameEl: string;
  nameEn: string;
  cultivationModel: 'individual' | 'area' | 'row' | 'custom';
  isPerennial: boolean;
  custom: boolean;
  varieties: CropVariety[];
}

export interface CropSeason {
  id: string;
  parcelId: string;
  parcelName: string;
  farmName: string;
  variety: { id: string; speciesEl: string; speciesEn: string; varietyName: string | null; scientificName: string | null };
  category: { id: string; key: string; nameEl: string; nameEn: string };
  cultivationModel: 'individual' | 'area' | 'row' | 'custom';
  startDate: string;
  endDate: string | null;
  productionSeason: string | null;
  cultivatedAreaM2: number;
  plantingDensity: number | null;
  densityUnit: string | null;
  rowSpacingM: number | null;
  plantSpacingM: number | null;
  irrigationMethod: string;
  soil: { texture?: string; ph?: number };
  notes: string | null;
  status: 'active' | 'ended' | 'cancelled';
  endReason: string | null;
}

export interface ParcelCrops {
  parcelAreaM2: number;
  cultivatedNowM2: number;
  availableNowM2: number;
  current: CropSeason[];
  history: CropSeason[];
}

export interface CropSummary {
  totalParcelAreaM2: number;
  cultivatedM2: number;
  uncultivatedM2: number;
  byCategory: { key: string; nameEl: string; nameEn: string; areaM2: number; parcels: number }[];
  byVariety: { categoryKey: string; speciesEl: string; speciesEn: string; varietyName: string | null; areaM2: number; parcels: number }[];
}

export type HealthStatus = 'healthy' | 'attention' | 'sick' | 'dead' | 'unknown';

export interface Plant {
  id: string;
  code: string;
  qrToken: string;
  parcelId: string;
  parcelName: string;
  cropSeasonId: string | null;
  variety: { id: string; speciesEl: string; speciesEn: string; varietyName: string | null } | null;
  lon: number;
  lat: number;
  locationSource: 'gps' | 'map' | 'imported' | 'generated' | 'detected';
  locationAccuracyM: number | null;
  plantingDate: string | null;
  estimatedAgeYears: number | null;
  healthStatus: HealthStatus;
  status: 'active' | 'removed';
  removedOn: string | null;
  removedReason: string | null;
  notes: string | null;
}

export interface PlantDetail extends Plant {
  activities?: { id: string; type: ActivityType; customType: string | null; startedAt: string; target: 'whole_parcel' | 'area' | 'trees'; products: string[]; harvest: { quantity: number; unit: string } | null }[];
  events: { id: string; type: string; healthStatus: HealthStatus | null; note: string | null; data: Record<string, any>; recordedOn: string; createdBy: string }[];
  groups: { id: string; name: string }[];
}

export interface PlantList {
  items: Plant[];
  total: number;
  healthCounts: Partial<Record<HealthStatus, number>>;
}

export interface PlantGroup {
  id: string;
  name: string;
  parcelId: string | null;
  plants: number;
}

export interface PlantFeatureCollection {
  type: 'FeatureCollection';
  truncated: boolean;
  features: { type: 'Feature'; id: string; properties: { id: string; code: string; health: HealthStatus; parcelId: string }; geometry: { type: 'Point'; coordinates: number[] } }[];
}

export type PassportSection = 'location' | 'cadastre' | 'notes' | 'crops' | 'trees' | 'tree_positions' | 'timeline' | 'activities' | 'production' | 'costs' | 'documents';

export interface PassportCrop {
  id: string;
  speciesEl: string;
  speciesEn: string;
  varietyName: string | null;
  scientificName: string | null;
  categoryEl: string;
  categoryEn: string;
  cultivationModel: string;
  startDate: string;
  endDate: string | null;
  productionSeason: string | null;
  cultivatedAreaM2: number;
  plantingDensity: number | null;
  densityUnit: string | null;
  rowSpacingM: number | null;
  plantSpacingM: number | null;
  irrigationMethod: string;
  status: 'active' | 'ended';
  endReason: string | null;
  notes: string | null;
}

export interface PassportTimelineItem {
  type: string;
  day: string;
  at: string;
  data: Record<string, any>;
}

export interface Passport {
  generatedAt: string;
  sections: PassportSection[];
  organization: { name: string };
  parcel: { id: string; code: string | null; name: string; farmName: string; status: string; areaM2: number; perimeterM: number; createdAt: string; updatedAt: string };
  notes?: string | null;
  location?: { geometry: { type: 'MultiPolygon'; coordinates: number[][][][] }; labelPoint: [number, number]; bbox: [number, number, number, number] };
  cadastre?: {
    references: { nationalRef: string; municipality: string | null; description: string | null; source: string; verificationStatus: string; linkedSince: string }[];
    boundary: { version: number; versionCount: number; source: string; accuracyM: number | null; verificationStatus: string; updatedAt: string };
  };
  crops?: { parcelAreaM2: number; cultivatedNowM2: number; current: PassportCrop[]; history: PassportCrop[] };
  trees?: {
    total: number;
    removed: number;
    health: Record<HealthStatus, number>;
    varieties: { speciesEl: string | null; speciesEn: string | null; varietyName: string | null; count: number }[];
    plantingDates: { first: string | null; last: string | null; recorded: number };
    lastHealthCheck: string | null;
  };
  treePositions?: PlantFeatureCollection;
  timeline?: { truncated: boolean; items: PassportTimelineItem[] };
  activities?: PassportActivities;
  production?: PassportProduction;
  costs?: PassportCosts;
  documents?: DocumentItem[];
  /** Only when opened through a share. */
  share?: { id: string; sharedBy: string; message: string | null; expiresAt: string | null };
}

export interface PassportShare {
  id: string;
  parcelId: string;
  parcelName: string;
  email: string;
  sections: PassportSection[];
  message: string | null;
  expiresAt: string | null;
  status: 'active' | 'expired' | 'revoked';
  createdAt: string;
  createdBy: string;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
}

export interface SharedWithMe {
  id: string;
  organizationName: string;
  parcelId: string;
  parcelName: string;
  parcelCode: string | null;
  farmName: string;
  sharedBy: string;
  sections: PassportSection[];
  message: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export type ActivityType =
  | 'spraying' | 'fertilization' | 'irrigation' | 'pruning' | 'harvesting' | 'planting'
  | 'weed_control' | 'pest_management' | 'disease_management' | 'soil_preparation' | 'machinery' | 'other';

export interface Product {
  id: string;
  name: string;
  kind: 'crop_protection' | 'fertilizer' | 'seed' | 'water' | 'fuel' | 'other';
  activeIngredient: string | null;
  authorizationNumber: string | null;
  manufacturer: string | null;
  defaultUnit: string;
  phiDays: number | null;
  reentryHours: number | null;
  notes: string | null;
  status: 'active' | 'archived';
  usedCount?: number;
}

export interface ActivityLine {
  productId: string;
  productName: string;
  productKind: string;
  activeIngredient: string | null;
  authorizationNumber: string | null;
  phiDays: number | null;
  reentryHours: number | null;
  quantity: number;
  unit: string;
  rate: number | null;
  rateUnit: string | null;
  costMinor: number | null;
}

export interface ActivityWeather {
  temperatureC?: number;
  windKmh?: number;
  humidityPct?: number;
  conditions?: string;
}

export interface Activity {
  id: string;
  chainId: string;
  version: number;
  status: 'recorded' | 'superseded' | 'voided';
  type: ActivityType;
  customType: string | null;
  parcel: { id: string; name: string; farmName: string };
  cropSeasonId: string | null;
  crop: { speciesEl: string; speciesEn: string; varietyName: string | null } | null;
  startedAt: string;
  endedAt: string | null;
  target: 'whole_parcel' | 'area' | 'trees';
  areaM2: number;
  plantCount: number;
  responsible: { id: string; name: string } | null;
  performedBy: string | null;
  costMinor: number | null;
  totalCostMinor: number | null;
  currency: string;
  weather: ActivityWeather | null;
  harvest: { quantity: number; unit: string; quality: string | null } | null;
  notes: string | null;
  products: ActivityLine[];
  phiUntil: string | null;
  photoCount: number;
  documentCount: number;
  correctionReason: string | null;
  voided: { reason: string; at: string } | null;
  createdAt: string;
  createdBy: string;
}

export interface ActivityWarning {
  code: 'phi_not_elapsed' | 'missing_authorization' | string;
  productName?: string;
  appliedOn?: string;
  until?: string;
  activityId?: string;
}

export interface Attachment {
  id: string;
  kind: 'photo' | 'document';
  fileName: string;
  contentType: string;
  sizeBytes: number;
  caption: string | null;
  createdAt: string;
  createdBy: string;
}

export interface ActivityDetail extends Activity {
  area: { type: 'MultiPolygon'; coordinates: number[][][][] } | null;
  plantIds: string[];
  versions: { id: string; version: number; status: Activity['status']; createdAt: string; createdBy: string; correctionReason: string | null; voided: { reason: string; at: string; by: string } | null }[];
  attachments: Attachment[];
  currentVersionId: string | null;
  warnings: ActivityWarning[];
}

export interface ActivityList {
  total: number;
  items: Activity[];
}

export interface AuditEvent {
  id: string;
  actorUserId: string | null;
  actorName: string | null;
  entityType: string;
  entityId: string | null;
  action: string;
  before: unknown;
  after: unknown;
  at: string;
}

export interface PassportActivities {
  total: number;
  byType: { type: ActivityType; count: number; last: string }[];
  phiActive: { activityId: string; productName: string; authorizationNumber: string | null; appliedOn: string; until: string }[];
  recent: {
    id: string;
    type: ActivityType;
    customType: string | null;
    startedAt: string;
    target: Activity['target'];
    areaM2: number;
    plantCount: number;
    products: { productName: string; authorizationNumber: string | null; phiDays: number | null; quantity: number; unit: string; rate: number | null; rateUnit: string | null }[];
    harvest: Activity['harvest'];
    notes: string | null;
    photoCount: number;
  }[];
  photos: { id: string; fileName: string; caption: string | null; activityType: ActivityType; takenOn: string }[];
}

export interface PassportProduction {
  byYear: { year: number; speciesEl: string | null; speciesEn: string | null; varietyName: string | null; unit: string; quantity: number; harvests: number; perTree: number | null }[];
  treeCount: number;
  harvests: { id: string; day: string; quantity: number; unit: string; quality: string | null; plantCount: number | null }[];
}

export interface PassportCosts {
  byYear: { year: number; currency: string; workMinor: number; productsMinor: number; totalMinor: number; byType: { type: ActivityType; totalMinor: number }[] }[];
}

export const DOCUMENT_CATEGORIES = ['ownership', 'cadastral', 'invoice', 'soil_analysis', 'certification', 'report', 'map', 'other'] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export interface DocumentItem {
  id: string;
  category: DocumentCategory;
  title: string;
  description: string | null;
  tags: string[];
  parcelId: string | null;
  parcelName: string | null;
  plantId: string | null;
  plantCode: string | null;
  sensitive: boolean;
  version: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  uploadedBy: string | null;
  uploadedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersion {
  version: number;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  note: string | null;
  uploadedBy: string | null;
  uploadedAt: string;
}

export type AdvicePriority = 'info' | 'important' | 'urgent';
export type AdviceStatus = 'open' | 'acknowledged' | 'done' | 'declined' | 'withdrawn';

export interface Advice {
  id: string;
  parcelId: string;
  parcelName: string;
  title: string;
  body: string;
  priority: AdvicePriority;
  status: AdviceStatus;
  dueDate: string | null;
  taskId: string | null;
  authorId: string;
  authorName: string | null;
  comments: number;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface AdviceMessage {
  id: string;
  kind: 'comment' | 'status';
  status: AdviceStatus | null;
  body: string | null;
  authorId: string;
  authorName: string | null;
  createdAt: string;
}
