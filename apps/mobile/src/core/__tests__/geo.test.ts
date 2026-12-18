import { distanceToRingsM, haversineM, makeProjector, pointInRing, ringPath, ringsOf } from '../geo';

const sq = (lon: number, lat: number, d = 0.001): [number, number][] => [[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]];

describe('geo', () => {
  it('measures distances', () => {
    expect(haversineM([22, 37], [22, 37.001])).toBeGreaterThan(110);
    expect(haversineM([22, 37], [22, 37.001])).toBeLessThan(112);
  });
  it('knows inside from outside, and how far outside', () => {
    const ring = sq(22, 37);
    expect(pointInRing([22.0005, 37.0005], ring)).toBe(true);
    expect(pointInRing([22.01, 37], ring)).toBe(false);
    expect(distanceToRingsM([22.0005, 37.0005], [ring])).toBe(0);
    const d = distanceToRingsM([22.0015, 37.0005], [ring]);
    expect(d).toBeGreaterThan(39);
    expect(d).toBeLessThan(45);
  });
  it('reads outer rings of polygons and multipolygons', () => {
    expect(ringsOf({ type: 'Polygon', coordinates: [sq(1, 1)] }).length).toBe(1);
    expect(ringsOf({ type: 'MultiPolygon', coordinates: [[sq(1, 1)], [sq(2, 2)]] }).length).toBe(2);
    expect(ringsOf(null)).toEqual([]);
  });
  it('projects north up inside the picture', () => {
    const ring = sq(22, 37);
    const proj = makeProjector(ring, 300);
    const [x, y] = proj.project([22, 37.001]); // north-west corner
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(proj.project([22, 37])[1]); // north is higher on screen
    expect(ringPath(ring, proj).startsWith('M')).toBe(true);
    for (const p of ring) {
      const [px, py] = proj.project(p);
      expect(px).toBeGreaterThanOrEqual(0);
      expect(px).toBeLessThanOrEqual(300);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(py).toBeLessThanOrEqual(proj.height);
    }
  });
});
