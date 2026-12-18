/**
 * Reads tree coordinates from a CSV exported by a GPS app or spreadsheet.
 * Accepts comma or semicolon separators, Greek or English column names,
 * and decimal commas when the separator is a semicolon.
 */
export function parsePointsCsv(text: string): { lon: number; lat: number; code?: string }[] | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;
  const sep = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  const header = lines[0].split(sep).map((h) => h.trim().toLowerCase().replace(/"/g, ''));
  const find = (names: string[]) => header.findIndex((h) => names.includes(h));
  const iLat = find(['lat', 'latitude', 'y', 'πλάτος', 'γεωγραφικό πλάτος']);
  const iLon = find(['lon', 'lng', 'long', 'longitude', 'x', 'μήκος', 'γεωγραφικό μήκος']);
  const iCode = find(['code', 'id', 'name', 'κωδικός', 'όνομα']);
  if (iLat < 0 || iLon < 0) return null;
  const num = (s: string | undefined) => Number((s ?? '').trim().replace(/"/g, '').replace(',', '.'));
  const out: { lon: number; lat: number; code?: string }[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(sep);
    const lat = num(cells[iLat]);
    const lon = num(cells[iLon]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const code = iCode >= 0 ? cells[iCode]?.trim().replace(/"/g, '').slice(0, 40) : undefined;
    out.push({ lon, lat, ...(code ? { code } : {}) });
  }
  return out;
}
