'use client';

import type { ActivityType } from './api';

/** Colour per activity type, for dots and badges. */
export const ACTIVITY_COLORS: Record<ActivityType, string> = {
  spraying: '#0e7490',
  fertilization: '#a16207',
  irrigation: '#2563eb',
  pruning: '#65a30d',
  harvesting: '#c2410c',
  planting: '#15803d',
  weed_control: '#7c3aed',
  pest_management: '#be123c',
  disease_management: '#db2777',
  soil_preparation: '#78716c',
  machinery: '#475569',
  other: '#a8a29e',
};

export const ACTIVITY_TYPES: ActivityType[] = [
  'spraying', 'fertilization', 'irrigation', 'pruning', 'harvesting', 'planting',
  'weed_control', 'pest_management', 'disease_management', 'soil_preparation', 'machinery', 'other',
];
export const QUANTITY_UNITS = ['kg', 'g', 'l', 'ml', 't', 'm3', 'pcs', 'h'] as const;
export const RATE_UNITS = ['kg_per_stremma', 'l_per_stremma', 'kg_per_ha', 'l_per_ha', 'g_per_100l', 'ml_per_100l', 'kg_per_tree', 'l_per_tree', 'm3_per_stremma'] as const;
export const HARVEST_UNITS = ['kg', 't', 'l', 'pcs', 'crates'] as const;
export const PRODUCT_KINDS = ['crop_protection', 'fertilizer', 'seed', 'water', 'fuel', 'other'] as const;
export const WEATHER_CONDITIONS = ['clear', 'partly_cloudy', 'cloudy', 'rain', 'fog', 'snow'] as const;

export function formatMoney(minor: number | null | undefined, locale: 'el' | 'en', currency = 'EUR'): string {
  if (minor === null || minor === undefined) return '–';
  return new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
}

export function formatNumber(n: number, locale: 'el' | 'en'): string {
  return new Intl.NumberFormat(locale === 'el' ? 'el-GR' : 'en-GB', { maximumFractionDigits: 3 }).format(n);
}

export function formatDateTime(iso: string, locale: 'el' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'el' ? 'el-GR' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** Value for <input type="datetime-local"> in the browser's time zone. */
export function toLocalInput(iso: string | Date): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Shrinks a photo to at most `max` px on its long side, as JPEG. Drops EXIF (incl. GPS) on the way. */
export async function shrinkImage(file: File, max = 2000): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ?? file), 'image/jpeg', 0.85));
}

/** "1 δέντρο" / "N δέντρα". */
export function treesLabel(n: number, t: (k: 'activity.trees' | 'activity.trees_one', v?: Record<string, string>) => string, fmt: (n: number) => string = String): string {
  return n === 1 ? t('activity.trees_one') : t('activity.trees', { n: fmt(n) });
}
