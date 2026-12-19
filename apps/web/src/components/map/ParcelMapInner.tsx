'use client';

import maplibregl, { GeoJSONSource, Map as MlMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useRef, useState } from 'react';
import { TerraDraw, TerraDrawLineStringMode, TerraDrawPolygonMode, TerraDrawRenderMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import type { ParcelFeatureCollection } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { Basemap, BASEMAPS, GLYPHS, GREECE_BOUNDS } from '@/lib/map';
import { HEALTH_COLORS } from '@/lib/plants';

export type MapMode = 'view' | 'draw' | 'edit' | 'measure' | 'pick' | 'move';
export type Polygon = { type: 'Polygon'; coordinates: number[][][] };
export type Bbox = [number, number, number, number];

export interface ParcelMapProps {
  parcels: ParcelFeatureCollection;
  selectedId?: string | null;
  onSelect?(id: string | null): void;
  /** Called after the map stops moving, with "minLon,minLat,maxLon,maxLat". */
  onViewportChange?(bbox: string, zoom: number): void;
  /** Fit the view to these bounds whenever `fitKey` changes. */
  fit?: { bbox: Bbox; key: string } | null;
  mode: MapMode;
  /** Polygon to edit in "edit" mode. */
  editGeometry?: Polygon | null;
  /** Extra outline, e.g. an earlier boundary version (dashed). */
  ghost?: { type: 'MultiPolygon'; coordinates: number[][][][] } | null;
  onGeometryChange?(g: Polygon | null): void;
  onDrawFinish?(g: Polygon): void;
  onMeasure?(coords: number[][] | null): void;
  /** Trees/plants as GeoJSON points (clustered when zoomed out, coloured by health). */
  points?: PointFeatureCollection | null;
  selectedPointId?: string | null;
  /** Several highlighted points, e.g. trees chosen for an activity. */
  selectedPointIds?: string[] | null;
  onPointSelect?(id: string): void;
  /** Unsaved points shown for checking, e.g. a planting grid preview. */
  previewPoints?: number[][] | null;
  /** "pick" mode: the next click on the map returns its position. */
  onPick?(lon: number, lat: number): void;
  /** "move" mode: a tree was dragged and dropped at a new position. */
  onPointMove?(id: string, lon: number, lat: number): void;
  /** "move" mode: someone tried to drag a tree that is locked in place. */
  onLockedPoint?(id: string): void;
  className?: string;
}

export interface PointFeatureCollection {
  type: 'FeatureCollection';
  features: { type: 'Feature'; id?: string; properties: { id: string; code: string; health: string; locked?: boolean }; geometry: { type: 'Point'; coordinates: number[] } }[];
}



const EMPTY: ParcelFeatureCollection = { type: 'FeatureCollection', features: [] };
const BASEMAP_KEY = 'agroos.basemap';

const COLORS = { fill: '#5e9a63', line: '#27512d', selected: '#f59e0b', ghost: '#7c3aed' };

export default function ParcelMapInner(props: ParcelMapProps) {
  const { t } = useI18n();
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  /** The tree being dragged in "move" mode. */
  const dragRef = useRef<{ id: string; start: number[]; at: number[] | null } | null>(null);
  /** A tree was dropped and its new position is not back from the server yet. */
  const pendingRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [basemap, setBasemap] = useState<Basemap>('satellite');
  // Keep the latest callbacks without re-creating the map.
  const cb = useRef(props);
  cb.current = props;

  // Create the map once.
  useEffect(() => {
    if (!container.current) return;
    let saved: Basemap = 'satellite';
    try {
      const v = localStorage.getItem(BASEMAP_KEY);
      if (v === 'standard' || v === 'satellite' || v === 'terrain') saved = v;
    } catch {
      /* ignore */
    }
    setBasemap(saved);

    const map = new maplibregl.Map({
      container: container.current,
      bounds: GREECE_BOUNDS,
      attributionControl: { compact: true },
      style: {
        version: 8,
        glyphs: GLYPHS,
        sources: Object.fromEntries(
          (Object.keys(BASEMAPS) as Basemap[]).map((k) => [
            `base-${k}`,
            { type: 'raster', tiles: BASEMAPS[k].tiles, tileSize: 256, maxzoom: BASEMAPS[k].maxzoom, attribution: BASEMAPS[k].attribution },
          ]),
        ),
        layers: [
          { id: 'background', type: 'background', paint: { 'background-color': '#e7e5e4' } },
          ...(Object.keys(BASEMAPS) as Basemap[]).map((k) => ({
            id: `base-${k}`,
            type: 'raster' as const,
            source: `base-${k}`,
            layout: { visibility: (k === saved ? 'visible' : 'none') as 'visible' | 'none' },
          })),
        ],
      },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
    map.addControl(new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: true }), 'top-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    map.on('load', () => {
      map.addSource('parcels', { type: 'geojson', data: EMPTY as never, promoteId: 'id' });
      map.addSource('ghost', { type: 'geojson', data: EMPTY as never });
      map.addLayer({ id: 'parcels-fill', type: 'fill', source: 'parcels', paint: { 'fill-color': COLORS.fill, 'fill-opacity': 0.28 } });
      map.addLayer({ id: 'parcels-line', type: 'line', source: 'parcels', paint: { 'line-color': '#ffffff', 'line-width': 2.2 } });
      map.addLayer({ id: 'parcels-line-inner', type: 'line', source: 'parcels', paint: { 'line-color': COLORS.line, 'line-width': 1 } });
      map.addLayer({
        id: 'parcels-selected',
        type: 'line',
        source: 'parcels',
        filter: ['==', ['get', 'id'], ''],
        paint: { 'line-color': COLORS.selected, 'line-width': 3.5 },
      });
      map.addLayer({
        id: 'ghost-line',
        type: 'line',
        source: 'ghost',
        paint: { 'line-color': COLORS.ghost, 'line-width': 2.5, 'line-dasharray': [2, 2] },
      });
      map.addLayer({
        id: 'parcels-label',
        type: 'symbol',
        source: 'parcels',
        minzoom: 13,
        layout: {
          'text-field': ['coalesce', ['get', 'label'], ['get', 'name']],
          'text-font': ['Open Sans Semibold'],
          'text-size': 12,
          'text-max-width': 12,
        },
        paint: { 'text-color': '#ffffff', 'text-halo-color': '#1b3420', 'text-halo-width': 1.4 },
      });

      map.addSource('preview', { type: 'geojson', data: EMPTY as never });
      map.addLayer({
        id: 'preview-points',
        type: 'circle',
        source: 'preview',
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 1.5, 19, 6], 'circle-color': '#f59e0b', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 0.8 },
      });
      map.addSource('plants', { type: 'geojson', data: EMPTY as never, cluster: true, clusterMaxZoom: 17, clusterRadius: 36, promoteId: 'id' });
      map.addLayer({
        id: 'plants-clusters',
        type: 'circle',
        source: 'plants',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': '#27512d',
          'circle-opacity': 0.85,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
          'circle-radius': ['step', ['get', 'point_count'], 13, 50, 17, 500, 22, 2000, 27],
        },
      });
      map.addLayer({
        id: 'plants-cluster-count',
        type: 'symbol',
        source: 'plants',
        filter: ['has', 'point_count'],
        layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Open Sans Semibold'], 'text-size': 11 },
        paint: { 'text-color': '#ffffff' },
      });
      map.addLayer({
        id: 'plants-points',
        type: 'circle',
        source: 'plants',
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 3, 19, 8],
          'circle-color': ['match', ['get', 'health'], ...Object.entries(HEALTH_COLORS).flat(), '#a8a29e'] as never,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.2,
        },
      });
      map.addLayer({
        id: 'plants-selected',
        type: 'circle',
        source: 'plants',
        filter: ['==', ['get', 'id'], ''],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 7, 19, 13], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': COLORS.selected, 'circle-stroke-width': 3 },
      });
      // "move" mode: every tree is shown on its own (no clusters) and can be dragged.
      map.addSource('plants-flat', { type: 'geojson', data: EMPTY as never });
      map.addSource('plants-drag', { type: 'geojson', data: EMPTY as never });
      map.addLayer({
        id: 'plants-flat-points',
        type: 'circle',
        source: 'plants-flat',
        layout: { visibility: 'none' },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 4, 19, 10],
          'circle-color': ['match', ['get', 'health'], ...Object.entries(HEALTH_COLORS).flat(), '#a8a29e'] as never,
          // A locked tree has a dark ring and cannot be dragged.
          'circle-stroke-color': ['case', ['==', ['get', 'locked'], true], '#1c1917', '#ffffff'] as never,
          'circle-stroke-width': ['case', ['==', ['get', 'locked'], true], 2.5, 1.5] as never,
        },
      });
      map.addLayer({
        id: 'plants-drag-point',
        type: 'circle',
        source: 'plants-drag',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 15, 6, 19, 13],
          'circle-color': COLORS.selected,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.5,
        },
      });

      const setDragPoint = (c: number[] | null) =>
        (map.getSource('plants-drag') as GeoJSONSource).setData({
          type: 'FeatureCollection',
          features: c ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } }] : [],
        } as never);
      const startDrag = (e: maplibregl.MapLayerMouseEvent | maplibregl.MapLayerTouchEvent) => {
        if (cb.current.mode !== 'move') return;
        if ('points' in e && e.points.length !== 1) return; // two fingers: let the map zoom
        const f = e.features?.[0];
        const id = f?.properties?.id as string | undefined;
        if (!f || !id) return;
        if (f.properties?.locked === true) {
          cb.current.onLockedPoint?.(id);
          return; // the map pans as usual
        }
        e.preventDefault();
        map.dragPan.disable();
        dragRef.current = { id, start: (f.geometry as unknown as { coordinates: number[] }).coordinates, at: null };
        map.setFilter('plants-flat-points', ['!=', ['get', 'id'], id]);
        setDragPoint(dragRef.current.start);
        map.getCanvas().style.cursor = 'grabbing';
      };
      const moveDrag = (e: maplibregl.MapMouseEvent | maplibregl.MapTouchEvent) => {
        const d = dragRef.current;
        if (!d) return;
        d.at = [e.lngLat.lng, e.lngLat.lat];
        setDragPoint(d.at);
      };
      const endDrag = () => {
        const d = dragRef.current;
        if (!d) return;
        dragRef.current = null;
        map.dragPan.enable();
        map.getCanvas().style.cursor = '';
        if (d.at) {
          // Keep the tree where it was dropped until the saved positions come back.
          pendingRef.current = true;
          cb.current.onPointMove?.(d.id, d.at[0], d.at[1]);
        } else {
          map.setFilter('plants-flat-points', null);
          setDragPoint(null);
        }
      };
      map.on('mousedown', 'plants-flat-points', startDrag);
      map.on('touchstart', 'plants-flat-points', startDrag);
      map.on('mousemove', moveDrag);
      map.on('touchmove', moveDrag);
      map.on('mouseup', endDrag);
      map.on('touchend', endDrag);
      map.on('touchcancel', endDrag);
      map.on('mouseenter', 'plants-flat-points', () => {
        if (cb.current.mode === 'move' && !dragRef.current) map.getCanvas().style.cursor = 'grab';
      });
      map.on('mousemove', 'plants-flat-points', (e) => {
        if (cb.current.mode === 'move' && !dragRef.current) map.getCanvas().style.cursor = e.features?.[0]?.properties?.locked === true ? 'not-allowed' : 'grab';
      });
      map.on('mouseleave', 'plants-flat-points', () => {
        if (cb.current.mode === 'move' && !dragRef.current) map.getCanvas().style.cursor = '';
      });

      map.on('click', 'plants-points', (e) => {
        if (cb.current.mode !== 'view') return;
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) {
          e.preventDefault();
          cb.current.onPointSelect?.(id);
        }
      });
      map.on('click', 'plants-clusters', async (e) => {
        const f = e.features?.[0];
        if (!f) return;
        e.preventDefault();
        const zoom = await (map.getSource('plants') as GeoJSONSource).getClusterExpansionZoom(f.properties?.cluster_id);
        map.easeTo({ center: (f.geometry as unknown as { coordinates: [number, number] }).coordinates, zoom });
      });
      for (const layer of ['plants-points', 'plants-clusters']) {
        map.on('mouseenter', layer, () => {
          if (cb.current.mode === 'view') map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layer, () => {
          if (cb.current.mode === 'view') map.getCanvas().style.cursor = '';
        });
      }
      map.on('click', (e) => {
        if (cb.current.mode === 'pick') cb.current.onPick?.(e.lngLat.lng, e.lngLat.lat);
      });

      map.on('click', 'parcels-fill', (e) => {
        if (cb.current.mode !== 'view' || e.defaultPrevented) return;
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) cb.current.onSelect?.(id);
      });
      map.on('click', (e) => {
        if (cb.current.mode !== 'view' || e.defaultPrevented) return;
        if (map.queryRenderedFeatures(e.point, { layers: ['parcels-fill', 'plants-points', 'plants-clusters'] }).length === 0) cb.current.onSelect?.(null);
      });
      map.on('mouseenter', 'parcels-fill', () => {
        if (cb.current.mode === 'view') map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'parcels-fill', () => {
        if (cb.current.mode === 'view') map.getCanvas().style.cursor = '';
      });
      const emitViewport = () => {
        const b = map.getBounds();
        cb.current.onViewportChange?.([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(6)).join(','), map.getZoom());
      };
      map.on('moveend', emitViewport);

      const draw = new TerraDraw({
        adapter: new TerraDrawMapLibreGLAdapter({ map }),
        modes: [
          new TerraDrawPolygonMode({
            styles: { fillColor: '#f59e0b', fillOpacity: 0.25, outlineColor: '#f59e0b', outlineWidth: 2, closingPointColor: '#ffffff' },
          }),
          new TerraDrawSelectMode({
            flags: {
              polygon: {
                feature: {
                  draggable: false,
                  selfIntersectable: false,
                  coordinates: { draggable: true, midpoints: true, deletable: true },
                },
              },
            },
            styles: { selectedPolygonColor: '#f59e0b', selectedPolygonOutlineColor: '#f59e0b', selectedPolygonFillOpacity: 0.25 },
          }),
          new TerraDrawLineStringMode({ styles: { lineStringColor: '#f59e0b', lineStringWidth: 3 } }),
          new TerraDrawRenderMode({ modeName: 'static', styles: {} }),
        ],
      });
      draw.start();
      draw.setMode('static');
      drawRef.current = draw;

      const polygons = () =>
        draw.getSnapshot().filter((f) => f.geometry.type === 'Polygon') as unknown as { geometry: Polygon }[];
      draw.on('change', () => {
        const mode = cb.current.mode;
        if (mode === 'draw' || mode === 'edit') {
          const p = polygons();
          cb.current.onGeometryChange?.(p.length ? p[p.length - 1].geometry : null);
        } else if (mode === 'measure') {
          const line = draw.getSnapshot().find((f) => f.geometry.type === 'LineString');
          cb.current.onMeasure?.(line ? (line.geometry.coordinates as number[][]) : null);
        }
      });
      draw.on('finish', (id) => {
        const mode = cb.current.mode;
        const f = draw.getSnapshotFeature(id);
        if (mode === 'draw' && f?.geometry.type === 'Polygon') {
          draw.setMode('static');
          cb.current.onDrawFinish?.(f.geometry as unknown as Polygon);
        }
        if (mode === 'measure' && f?.geometry.type === 'LineString') draw.setMode('static');
      });

      setReady(true);
      emitViewport();
    });

    return () => {
      try {
        drawRef.current?.stop();
      } catch {
        /* map already gone */
      }
      drawRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Basemap switch.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    (Object.keys(BASEMAPS) as Basemap[]).forEach((k) => map.setLayoutProperty(`base-${k}`, 'visibility', k === basemap ? 'visible' : 'none'));
    try {
      localStorage.setItem(BASEMAP_KEY, basemap);
    } catch {
      /* ignore */
    }
  }, [basemap, ready]);

  // Parcel data.
  useEffect(() => {
    if (!ready) return;
    (mapRef.current?.getSource('parcels') as GeoJSONSource | undefined)?.setData(props.parcels as never);
  }, [props.parcels, ready]);

  useEffect(() => {
    if (!ready) return;
    (mapRef.current?.getSource('ghost') as GeoJSONSource | undefined)?.setData((props.ghost ?? EMPTY) as never);
  }, [props.ghost, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    (map.getSource('plants') as GeoJSONSource | undefined)?.setData((props.points ?? EMPTY) as never);
    (map.getSource('plants-flat') as GeoJSONSource | undefined)?.setData((props.points ?? EMPTY) as never);
    // Fresh positions: drop the temporary marker of the last drag.
    if (pendingRef.current && !dragRef.current) {
      pendingRef.current = false;
      map.setFilter('plants-flat-points', null);
      (map.getSource('plants-drag') as GeoJSONSource | undefined)?.setData(EMPTY as never);
    }
  }, [props.points, ready]);

  // "move" mode swaps the clustered trees for draggable single trees.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const moving = props.mode === 'move';
    for (const id of ['plants-clusters', 'plants-cluster-count', 'plants-points', 'plants-selected']) map.setLayoutProperty(id, 'visibility', moving ? 'none' : 'visible');
    map.setLayoutProperty('plants-flat-points', 'visibility', moving ? 'visible' : 'none');
    if (!moving) {
      dragRef.current = null;
      pendingRef.current = false;
      map.dragPan.enable();
      map.setFilter('plants-flat-points', null);
      (map.getSource('plants-drag') as GeoJSONSource | undefined)?.setData(EMPTY as never);
    }
  }, [props.mode, ready]);

  useEffect(() => {
    if (!ready) return;
    const pts = props.previewPoints ?? [];
    (mapRef.current?.getSource('preview') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: pts.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })),
    } as never);
  }, [props.previewPoints, ready]);

  useEffect(() => {
    if (!ready) return;
    const ids = props.selectedPointIds ?? (props.selectedPointId ? [props.selectedPointId] : []);
    mapRef.current?.setFilter('plants-selected', ['in', ['get', 'id'], ['literal', ids]]);
  }, [props.selectedPointId, props.selectedPointIds, ready]);

  useEffect(() => {
    if (!ready) return;
    mapRef.current?.setFilter('parcels-selected', ['==', ['get', 'id'], props.selectedId ?? '']);
  }, [props.selectedId, ready]);

  // Fit.
  const fitKey = props.fit?.key;
  useEffect(() => {
    if (!ready || !props.fit) return;
    const [a, b, c, d] = props.fit.bbox;
    mapRef.current?.fitBounds([a, b, c, d], { padding: 60, maxZoom: 18, duration: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, ready]);

  // Drawing mode.
  useEffect(() => {
    const draw = drawRef.current;
    const map = mapRef.current;
    if (!ready || !draw || !map) return;
    draw.clear();
    const editing = props.mode !== 'view';
    map.setPaintProperty('parcels-fill', 'fill-opacity', editing ? 0.12 : 0.28);
    map.getCanvas().style.cursor = editing && props.mode !== 'move' ? 'crosshair' : '';
    if (props.mode === 'pick') draw.setMode('static');
    else if (props.mode === 'draw') draw.setMode('polygon');
    else if (props.mode === 'measure') draw.setMode('linestring');
    else if (props.mode === 'edit' && props.editGeometry) {
      const id = crypto.randomUUID();
      draw.setMode('select');
      draw.addFeatures([{ id, type: 'Feature', geometry: props.editGeometry, properties: { mode: 'polygon' } } as never]);
      draw.selectFeature(id);
    } else draw.setMode('static');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.mode, ready, props.editGeometry]);

  const labels: Record<Basemap, string> = {
    satellite: t('map.basemap.satellite'),
    standard: t('map.basemap.standard'),
    terrain: t('map.basemap.terrain'),
  };

  return (
    <div className={`relative ${props.className ?? ''}`}>
      <div ref={container} className="h-full w-full" data-testid="parcel-map" />
      <div className="absolute left-3 top-3 z-10 flex overflow-hidden rounded-lg bg-white text-xs font-medium shadow-md ring-1 ring-stone-200">
        {(['satellite', 'standard', 'terrain'] as Basemap[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setBasemap(k)}
            aria-pressed={basemap === k}
            className={`px-3 py-2 ${basemap === k ? 'bg-brand-600 text-white' : 'text-stone-700 hover:bg-stone-50'}`}
          >
            {labels[k]}
          </button>
        ))}
      </div>
    </div>
  );
}
