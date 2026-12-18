import { PolygonGeometry, PolygonGeometrySchema } from '@agroos/shared';
import { kml as kmlToGeoJson } from '@tmcw/togeojson';
import { DOMParser } from '@xmldom/xmldom';

export interface ImportedFeature {
  index: number;
  name: string;
  code?: string;
  geometry: PolygonGeometry;
}

export interface SkippedFeature {
  index: number;
  name?: string;
  reason: string;
}

const NAME_KEYS = ['name', 'Name', 'NAME', 'title', 'label', 'onoma', 'ΟΝΟΜΑ'];
const CODE_KEYS = ['code', 'Code', 'CODE', 'id_code'];

function pick(props: Record<string, unknown> | null | undefined, keys: string[]): string | undefined {
  if (!props) return undefined;
  for (const k of keys) {
    const v = props[k];
    if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return String(v).trim().slice(0, 200);
  }
  return undefined;
}

/** Drops altitude values: boundaries are stored in 2D. */
function strip2d(coords: unknown): unknown {
  if (Array.isArray(coords) && typeof coords[0] === 'number') return coords.slice(0, 2);
  return Array.isArray(coords) ? coords.map(strip2d) : coords;
}

function featuresOf(json: any): { geometry: any; properties: any }[] {
  if (!json || typeof json !== 'object') throw new Error('Not a GeoJSON object');
  if (json.type === 'FeatureCollection' && Array.isArray(json.features)) return json.features;
  if (json.type === 'Feature') return [json];
  if (typeof json.type === 'string' && 'coordinates' in json) return [{ geometry: json, properties: {} }];
  throw new Error('Expected a GeoJSON FeatureCollection, Feature or Geometry');
}

function parseKml(content: string): unknown {
  const errors: string[] = [];
  // xmldom never fetches external entities or DTDs.
  const doc = new DOMParser({
    onError: (level: string, msg: string) => {
      if (level !== 'warning') errors.push(msg);
    },
  }).parseFromString(content, 'text/xml');
  if (errors.length || !doc.documentElement) throw new Error(`Invalid KML: ${errors[0] ?? 'empty document'}`);
  return kmlToGeoJson(doc as unknown as Parameters<typeof kmlToGeoJson>[0]);
}

/** Parses an uploaded GeoJSON or KML file into polygon features, reporting what was skipped and why. */
export function parseBoundaryFile(format: 'geojson' | 'kml', content: string) {
  let json: unknown;
  if (format === 'geojson') {
    try {
      json = JSON.parse(content);
    } catch {
      throw new Error('The file is not valid JSON');
    }
  } else {
    json = parseKml(content);
  }

  const accepted: ImportedFeature[] = [];
  const skipped: SkippedFeature[] = [];
  featuresOf(json).forEach((f, index) => {
    const name = pick(f?.properties, NAME_KEYS);
    const geom = f?.geometry;
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
      skipped.push({ index, name, reason: `Not a polygon (${geom?.type ?? 'no geometry'})` });
      return;
    }
    const parsed = PolygonGeometrySchema.safeParse({ type: geom.type, coordinates: strip2d(geom.coordinates) });
    if (!parsed.success) {
      skipped.push({ index, name, reason: parsed.error.issues[0]?.message ?? 'Invalid coordinates' });
      return;
    }
    accepted.push({ index, name: name ?? `Parcel ${index + 1}`, code: pick(f?.properties, CODE_KEYS), geometry: parsed.data });
  });
  return { accepted, skipped };
}

export interface ExportFeature {
  id: string;
  name: string;
  code: string | null;
  farmName: string;
  areaM2: number;
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
}

export function toGeoJson(features: ExportFeature[]) {
  return {
    type: 'FeatureCollection',
    features: features.map((f) => ({
      type: 'Feature',
      id: f.id,
      properties: { id: f.id, name: f.name, code: f.code, farm: f.farmName, area_m2: f.areaM2 },
      geometry: f.geometry,
    })),
  };
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function toKml(features: ExportFeature[], documentName: string): string {
  const ring = (r: number[][]) => r.map(([x, y]) => `${x},${y}`).join(' ');
  const polygon = (p: number[][][]) =>
    `<Polygon><outerBoundaryIs><LinearRing><coordinates>${ring(p[0])}</coordinates></LinearRing></outerBoundaryIs>` +
    p
      .slice(1)
      .map((h) => `<innerBoundaryIs><LinearRing><coordinates>${ring(h)}</coordinates></LinearRing></innerBoundaryIs>`)
      .join('') +
    `</Polygon>`;
  const placemarks = features
    .map((f) => {
      const geom =
        f.geometry.coordinates.length === 1
          ? polygon(f.geometry.coordinates[0])
          : `<MultiGeometry>${f.geometry.coordinates.map(polygon).join('')}</MultiGeometry>`;
      return (
        `<Placemark><name>${esc(f.name)}</name>` +
        `<ExtendedData><Data name="id"><value>${f.id}</value></Data>` +
        (f.code ? `<Data name="code"><value>${esc(f.code)}</value></Data>` : '') +
        `<Data name="farm"><value>${esc(f.farmName)}</value></Data>` +
        `<Data name="area_m2"><value>${f.areaM2}</value></Data></ExtendedData>${geom}</Placemark>`
      );
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${esc(
    documentName,
  )}</name>\n${placemarks}\n</Document></kml>\n`;
}
