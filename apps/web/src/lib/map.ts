/**
 * Map tile configuration. Every basemap can be replaced through environment
 * variables, so the provider can change without code changes.
 *
 * The defaults are for DEVELOPMENT ONLY. OpenStreetMap's public tile servers and
 * Esri's public imagery endpoint have usage policies that do not cover a
 * commercial product. Before launch, configure a licensed provider (e.g. MapTiler).
 */
export type Basemap = 'standard' | 'satellite' | 'terrain';

interface BasemapConfig {
  tiles: string[];
  attribution: string;
  maxzoom: number;
}

const env = {
  standard: process.env.NEXT_PUBLIC_MAP_STANDARD_TILES,
  standardAttr: process.env.NEXT_PUBLIC_MAP_STANDARD_ATTRIBUTION,
  satellite: process.env.NEXT_PUBLIC_MAP_SATELLITE_TILES,
  satelliteAttr: process.env.NEXT_PUBLIC_MAP_SATELLITE_ATTRIBUTION,
  terrain: process.env.NEXT_PUBLIC_MAP_TERRAIN_TILES,
  terrainAttr: process.env.NEXT_PUBLIC_MAP_TERRAIN_ATTRIBUTION,
  glyphs: process.env.NEXT_PUBLIC_MAP_GLYPHS,
};

export const BASEMAPS: Record<Basemap, BasemapConfig> = {
  standard: {
    tiles: [env.standard || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    attribution: env.standardAttr || '© OpenStreetMap contributors',
    maxzoom: 19,
  },
  satellite: {
    tiles: [env.satellite || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    attribution: env.satelliteAttr || 'Imagery © Esri, Maxar, Earthstar Geographics',
    maxzoom: 19,
  },
  terrain: {
    tiles: [env.terrain || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'],
    attribution: env.terrainAttr || 'Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors',
    maxzoom: 18,
  },
};

export const GLYPHS = env.glyphs || 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf';

/** Greece, used when an organization has no parcels yet. */
export const GREECE_BOUNDS: [number, number, number, number] = [19.3, 34.7, 29.7, 41.8];

export function unionBbox(boxes: [number, number, number, number][]): [number, number, number, number] | null {
  if (boxes.length === 0) return null;
  return boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

export function formatLength(m: number, locale: 'el' | 'en'): string {
  const fmt = new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB', { maximumFractionDigits: m < 1000 ? 1 : 2 });
  return m < 1000 ? `${fmt.format(m)} m` : `${fmt.format(m / 1000)} km`;
}
