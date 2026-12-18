export type Position = [number, number]; // [lon, lat]
export type Ring = Position[];

/** Outer rings of a (Multi)Polygon geometry. */
export function ringsOf(geometry: any): Ring[] {
  if (!geometry) return [];
  if (geometry.type === 'Polygon') return [geometry.coordinates[0]];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.map((p: Position[][]) => p[0]);
  return [];
}

export function haversineM(a: Position, b: Position): number {
  const R = 6_371_008.8;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function pointInRing(p: Position, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Shortest distance in metres from a point to the outline of the rings (0 when inside). */
export function distanceToRingsM(p: Position, rings: Ring[]): number {
  if (rings.some((r) => pointInRing(p, r))) return 0;
  const kx = 111_320 * Math.cos((p[1] * Math.PI) / 180);
  const ky = 111_000;
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const ax = (ring[i][0] - p[0]) * kx, ay = (ring[i][1] - p[1]) * ky;
      const bx = (ring[i + 1][0] - p[0]) * kx, by = (ring[i + 1][1] - p[1]) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

export interface Projector {
  project(p: Position): [number, number];
  width: number;
  height: number;
}

/** Fits the given points into a width x height picture, north up, true proportions. */
export function makeProjector(points: Position[], width: number, padding = 12): Projector {
  const lons = points.map((p) => p[0]);
  const lats = points.map((p) => p[1]);
  const minLon = Math.min(...lons), maxLon = Math.max(...lons);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLon - minLon) * k, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const scale = (width - 2 * padding) / spanX;
  const height = Math.round(Math.min(spanY * scale, width * 1.3) + 2 * padding);
  const s = Math.min(scale, (height - 2 * padding) / spanY);
  const offX = (width - spanX * s) / 2;
  const offY = (height - spanY * s) / 2;
  return {
    width,
    height,
    project: (p) => [offX + (p[0] - minLon) * k * s, offY + (maxLat - p[1]) * s],
  };
}

export function ringPath(ring: Ring, proj: Projector): string {
  return ring.map((p, i) => `${i === 0 ? 'M' : 'L'}${proj.project(p).map((n) => n.toFixed(1)).join(' ')}`).join(' ') + ' Z';
}
