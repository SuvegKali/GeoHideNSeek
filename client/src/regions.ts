// Region presets with verified Street View coverage.
// MUST match server/rooms.ts REGION_PRESETS — the server rejects anything else.
import type { MapScale } from './types';

export interface RegionPreset {
  id: string;
  label: string;
  scale: MapScale;
  /** Initial map center/zoom for HideView (client-only; id/label/scale mirror the server). */
  center: [number, number];
  zoom: number;
  /** Hide map restriction; mirrors server bounds (server enforces authoritatively). */
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number };
}

const WORLD = { minLat: -90, maxLat: 90, minLng: -180, maxLng: 180 };

export const REGION_PRESETS: RegionPreset[] = [
  { id: 'world', label: 'World', scale: 'WORLD', center: [20, 0], zoom: 2, bounds: WORLD },
  { id: 'europe', label: 'Europe', scale: 'CONTINENT', center: [50, 10], zoom: 4, bounds: { minLat: 35, maxLat: 72, minLng: -12, maxLng: 42 } },
  { id: 'asia', label: 'Asia', scale: 'CONTINENT', center: [35, 100], zoom: 3, bounds: { minLat: -11, maxLat: 46, minLng: 60, maxLng: 142 } },
  { id: 'north-america', label: 'North America', scale: 'CONTINENT', center: [40, -100], zoom: 3, bounds: { minLat: 7, maxLat: 72, minLng: -170, maxLng: -52 } },
  { id: 'africa', label: 'Africa', scale: 'CONTINENT', center: [5, 20], zoom: 3, bounds: { minLat: -35, maxLat: 37, minLng: -18, maxLng: 52 } },
  { id: 'united-states', label: 'United States', scale: 'COUNTRY', center: [39, -98], zoom: 4, bounds: { minLat: 24, maxLat: 50, minLng: -125, maxLng: -66 } },
  { id: 'france', label: 'France', scale: 'COUNTRY', center: [47, 2], zoom: 6, bounds: { minLat: 41, maxLat: 51.5, minLng: -5, maxLng: 10 } },
  { id: 'japan', label: 'Japan', scale: 'COUNTRY', center: [36, 138], zoom: 5, bounds: { minLat: 24, maxLat: 46, minLng: 127, maxLng: 143 } },
  { id: 'brazil', label: 'Brazil', scale: 'COUNTRY', center: [-10, -55], zoom: 4, bounds: { minLat: -34, maxLat: 6, minLng: -74, maxLng: -33 } },
  { id: 'paris', label: 'Paris', scale: 'CITY', center: [48.85, 2.35], zoom: 12, bounds: { minLat: 48.75, maxLat: 48.96, minLng: 2.18, maxLng: 2.48 } },
  { id: 'tokyo', label: 'Tokyo', scale: 'CITY', center: [35.68, 139.69], zoom: 12, bounds: { minLat: 35.55, maxLat: 35.82, minLng: 139.52, maxLng: 139.87 } },
  { id: 'new-york', label: 'New York', scale: 'CITY', center: [40.71, -74.0], zoom: 12, bounds: { minLat: 40.6, maxLat: 40.83, minLng: -74.05, maxLng: -73.7 } },
];

export function regionsFor(scale: MapScale): RegionPreset[] {
  return REGION_PRESETS.filter((r) => r.scale === scale);
}

/** Map center/zoom for a region id (world fallback for unknown ids). */
export function regionCenter(regionId: string | undefined): { lat: number; lng: number; zoom: number } {
  const preset = REGION_PRESETS.find((r) => r.id === regionId);
  if (preset) return { lat: preset.center[0], lng: preset.center[1], zoom: preset.zoom };
  return { lat: 20, lng: 0, zoom: 2 };
}

export const MODE_INFO: Record<string, string> = {
  CLASSIC: '1 seeker vs 2-9 hiders',
  '1V1': '1 seeker vs 1 hider (needs exactly 2 players)',
  TEAMS: 'N seekers vs M hiders (owner assigns teams)',
};
