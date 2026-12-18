/**
 * Lightweight geodesic estimates for live feedback while drawing or measuring.
 * The stored, authoritative area is always the one PostGIS computes on the
 * ellipsoid; these spherical values agree within a fraction of a percent.
 */

const R_AREA = 6378137; // same radius as the widely used spherical-excess method
const R_LENGTH = 6371008.8; // mean Earth radius
const rad = (d: number) => (d * Math.PI) / 180;

function ringArea(coords: number[][]): number {
  const n = coords.length;
  if (n < 3) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const p1 = coords[i];
    const p2 = coords[(i + 1) % n];
    const p3 = coords[(i + 2) % n];
    total += (rad(p3[0]) - rad(p1[0])) * Math.sin(rad(p2[1]));
  }
  return Math.abs((total * R_AREA * R_AREA) / 2);
}

function polygonArea(rings: number[][][]): number {
  if (rings.length === 0) return 0;
  return Math.max(0, ringArea(rings[0]) - rings.slice(1).reduce((s, r) => s + ringArea(r), 0));
}

/** Approximate area in m² of a GeoJSON Polygon or MultiPolygon. */
export function geodesicArea(geometry: { type: string; coordinates: unknown }): number {
  if (geometry.type === 'Polygon') return polygonArea(geometry.coordinates as number[][][]);
  if (geometry.type === 'MultiPolygon') return (geometry.coordinates as number[][][][]).reduce((s, p) => s + polygonArea(p), 0);
  return 0;
}

/** Great-circle length in metres of a sequence of [lon, lat] positions. */
export function lineLength(coords: number[][]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    const [lon1, lat1] = coords[i - 1];
    const [lon2, lat2] = coords[i];
    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    total += 2 * R_LENGTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return total;
}
