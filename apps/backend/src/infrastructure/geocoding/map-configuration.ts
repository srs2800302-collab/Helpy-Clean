import type { MapConfiguration } from '../../application/geocoding.js';

export function mapConfiguration(values: { MAP_TILE_URL?: string; MAP_ATTRIBUTION?: string; MAP_ATTRIBUTION_URL?: string; MAP_INITIAL_LATITUDE?: string; MAP_INITIAL_LONGITUDE?: string; MAP_INITIAL_ZOOM?: string }): MapConfiguration | null {
  const urlTemplate = values.MAP_TILE_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const initial = !values.MAP_TILE_URL || urlTemplate === 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const attribution = values.MAP_ATTRIBUTION ?? (initial ? 'OpenStreetMap contributors' : '');
  const attributionUrl = values.MAP_ATTRIBUTION_URL ?? (initial ? 'https://www.openstreetmap.org/copyright' : '');
  try {
    const latitude = Number(values.MAP_INITIAL_LATITUDE ?? '12.9236'), longitude = Number(values.MAP_INITIAL_LONGITUDE ?? '100.8825'), initialZoom = Number(values.MAP_INITIAL_ZOOM ?? '12');
    if ((values.MAP_INITIAL_LATITUDE === undefined) !== (values.MAP_INITIAL_LONGITUDE === undefined) ||
      [values.MAP_INITIAL_LATITUDE, values.MAP_INITIAL_LONGITUDE, values.MAP_INITIAL_ZOOM].some(value => value !== undefined && !value.trim()) ||
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180 || !Number.isFinite(initialZoom) || initialZoom < 0 || initialZoom > 19) return null;
    const tile = new URL(urlTemplate.replaceAll('{z}', '0').replaceAll('{x}', '0').replaceAll('{y}', '0')), credit = new URL(attributionUrl);
    if (!['{z}', '{x}', '{y}'].every(value => urlTemplate.includes(value)) || tile.protocol !== 'https:' || credit.protocol !== 'https:' ||
      tile.username || tile.password || tile.search || tile.hash || credit.username || credit.password || !attribution.trim()) return null;
    return { urlTemplate, attribution, attributionUrl, userAgent: 'org.helpy.helpy_mobile', initialCenter: { latitude, longitude }, initialZoom };
  } catch { return null; }
}
