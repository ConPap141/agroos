'use client';

import { HEALTH_COLORS } from '@/lib/plants';

const W = 640;
const H = 360;
const PAD = 24;
/** Above this many trees the printed sketch shows the outline only (keeps the PDF light). */
const MAX_POINTS = 4000;

/**
 * Static outline of the parcel for printing and PDF: map tiles do not print reliably,
 * this always does. Local equirectangular projection around the parcel centre, which is
 * exact enough at parcel scale. Includes a north arrow and a scale bar.
 */
export function BoundarySketch({
  geometry,
  points,
}: {
  geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
  points?: { properties: { health: string }; geometry: { coordinates: number[] } }[];
}) {
  const all = geometry.coordinates.flat(2);
  const lons = all.map((c) => c[0]);
  const lats = all.map((c) => c[1]);
  const lat0 = (Math.min(...lats) + Math.max(...lats)) / 2;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const ky = 110_574;
  const minX = Math.min(...lons) * kx;
  const maxX = Math.max(...lons) * kx;
  const minY = Math.min(...lats) * ky;
  const maxY = Math.max(...lats) * ky;
  const scale = Math.min((W - 2 * PAD) / Math.max(maxX - minX, 1), (H - 2 * PAD) / Math.max(maxY - minY, 1));
  const ox = (W - (maxX - minX) * scale) / 2;
  const oy = (H - (maxY - minY) * scale) / 2;
  const px = (lon: number) => ox + (lon * kx - minX) * scale;
  const py = (lat: number) => H - oy - (lat * ky - minY) * scale;

  const path = geometry.coordinates
    .flatMap((poly) => poly.map((ring) => ring.map((c, i) => `${i ? 'L' : 'M'}${px(c[0]).toFixed(1)} ${py(c[1]).toFixed(1)}`).join('') + 'Z'))
    .join('');

  // Scale bar: a round length close to a quarter of the drawing width.
  const target = (W / 4) / scale;
  const step = [1, 2, 5].flatMap((m) => [1, 10, 100, 1000, 10000].map((p) => m * p)).filter((v) => v <= target).pop() ?? 1;
  const barPx = step * scale;
  const label = step >= 1000 ? `${step / 1000} km` : `${step} m`;
  const pts = points && points.length <= MAX_POINTS ? points : [];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Parcel outline">
      <rect x="0" y="0" width={W} height={H} className="fill-stone-50 stroke-stone-200" />
      <path d={path} fillRule="evenodd" strokeWidth="1.5" className="fill-brand-100 stroke-brand-700" />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={px(p.geometry.coordinates[0])}
          cy={py(p.geometry.coordinates[1])}
          r={pts.length > 1500 ? 1 : 1.8}
          fill={HEALTH_COLORS[p.properties.health] ?? HEALTH_COLORS.unknown}
        />
      ))}
      <g transform={`translate(${W - 30} 40)`} className="fill-stone-700">
        <path d="M0 -16 L6 4 L0 0 L-6 4 Z" />
        <text y="18" textAnchor="middle" fontSize="11" fontFamily="sans-serif">N</text>
      </g>
      <g transform={`translate(16 ${H - 18})`} className="fill-stone-700" fontSize="11" fontFamily="sans-serif">
        <rect width={barPx} height="4" />
        <text x={barPx + 6} y="5">{label}</text>
      </g>
    </svg>
  );
}
