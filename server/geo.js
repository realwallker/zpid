import { config } from './config.js';

const R = 6371; // km
const toRad = d => (d * Math.PI) / 180;

export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function isValidPoint(p) {
  return p && Number.isFinite(p.lat) && Number.isFinite(p.lng) &&
    Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
}

// Ecuador continental + Galápagos (caja amplia).
export function isInEcuador(p) {
  return p.lat > -5.2 && p.lat < 1.7 && p.lng > -92.2 && p.lng < -75.0;
}

// Ruta en calle vía OSRM; si falla, estimación en línea recta con factor urbano.
export async function getRoute(from, to) {
  if (config.osrmUrl) {
    try {
      const url = `${config.osrmUrl}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
      const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const data = await res.json();
        const r = data.routes?.[0];
        if (r) {
          return {
            distanceKm: r.distance / 1000,
            durationMin: r.duration / 60,
            geometry: r.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
            source: 'osrm',
          };
        }
      }
    } catch { /* sin red o timeout: usamos la estimación */ }
  }
  const straight = haversineKm(from, to);
  const distanceKm = straight * 1.35;           // las calles no son líneas rectas
  const durationMin = (distanceKm / 22) * 60;   // ~22 km/h promedio urbano
  return { distanceKm, durationMin, geometry: [[from.lat, from.lng], [to.lat, to.lng]], source: 'estimate' };
}
