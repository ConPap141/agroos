'use client';

import dynamic from 'next/dynamic';
import { PageLoading } from '../ui';

// The map needs the browser (WebGL), so it is never rendered on the server.
export const ParcelMap = dynamic(() => import('./ParcelMapInner'), { ssr: false, loading: () => <PageLoading /> });
export type { Bbox, MapMode, ParcelMapProps, PointFeatureCollection, Polygon } from './ParcelMapInner';
