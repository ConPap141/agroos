import type { CropSeason } from './api';

/** Fixed colours per category so a crop looks the same on every screen. */
const CATEGORY_COLORS: Record<string, string> = {
  olive: '#5e7f2e',
  citrus: '#e8a317',
  fruit_trees: '#d9544d',
  nut_trees: '#8b5a2b',
  vineyard: '#7b2d5b',
  vegetables: '#3f9b5a',
  cereals: '#d4b54a',
  legumes: '#9a7b3c',
  greenhouse: '#2f8f9d',
  industrial: '#6c7a89',
  aromatic: '#8e6bbf',
  medicinal: '#4a9c8c',
  other: '#a8a29e',
};

export function categoryColor(key: string): string {
  return CATEGORY_COLORS[key] ?? '#a8a29e';
}

export function cropName(s: Pick<CropSeason, 'variety'>, locale: 'el' | 'en'): string {
  const species = locale === 'el' ? s.variety.speciesEl : s.variety.speciesEn;
  return s.variety.varietyName ? `${species} · ${s.variety.varietyName}` : species;
}

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
