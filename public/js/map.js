// Utilidades de mapa (Leaflet + OpenStreetMap/Nominatim).
/* global L */
import { getConfig } from './api.js';

export const QUITO = [-0.1807, -78.4678];

export async function createMap(el, { center = QUITO, zoom = 14 } = {}) {
  const cfg = await getConfig();
  const map = L.map(el, { zoomControl: false, attributionControl: true }).setView(center, zoom);
  L.tileLayer(cfg.tileUrl, { maxZoom: 19, attribution: cfg.tileAttribution }).addTo(map);
  L.control.zoom({ position: 'topright' }).addTo(map);
  return map;
}

export const icons = {
  pickup: () => L.divIcon({ className: '', html: '<div class="pin a"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  dropoff: () => L.divIcon({ className: '', html: '<div class="pin b"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
  me: () => L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }),
  car: (heading = 0) => L.divIcon({ className: '', html: `<div class="car-marker" style="transform:rotate(${heading || 0}deg)">🚘</div>`, iconSize: [26, 26], iconAnchor: [13, 13] }),
};

export function getPosition({ timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Tu navegador no permite geolocalización.'));
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, heading: p.coords.heading }),
      () => reject(new Error('No pudimos obtener tu ubicación. Actívala o marca el punto en el mapa.')),
      { enableHighAccuracy: true, timeout, maximumAge: 10000 });
  });
}

// --- Geocodificación (Nominatim). Uso moderado: con debounce y limitado a Ecuador. ---
const NOMINATIM = 'https://nominatim.openstreetmap.org';

export async function searchPlaces(q, near) {
  const params = new URLSearchParams({ q, format: 'jsonv2', countrycodes: 'ec', limit: '6', 'accept-language': 'es', addressdetails: '0' });
  if (near) {
    const d = 0.35;
    params.set('viewbox', `${near.lng - d},${near.lat + d},${near.lng + d},${near.lat - d}`);
  }
  const res = await fetch(`${NOMINATIM}/search?${params}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.map(p => ({ lat: Number(p.lat), lng: Number(p.lon), address: shortName(p.display_name) }));
}

export async function reverseGeocode({ lat, lng }) {
  try {
    const res = await fetch(`${NOMINATIM}/reverse?lat=${lat}&lon=${lng}&format=jsonv2&zoom=18&accept-language=es`,
      { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error();
    const d = await res.json();
    return shortName(d.display_name) || coordsLabel({ lat, lng });
  } catch { return coordsLabel({ lat, lng }); }
}

const coordsLabel = p => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;
const shortName = s => (s || '').split(',').slice(0, 3).join(',').trim();

export function debounce(fn, ms = 400) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// Electrolineras cercanas desde OpenStreetMap (Overpass). Datos comunitarios: pueden estar incompletos.
export async function nearbyChargers({ lat, lng }, radiusM = 8000) {
  const q = `[out:json][timeout:15];node["amenity"="charging_station"](around:${radiusM},${lat},${lng});out body 40;`;
  const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: 'data=' + encodeURIComponent(q),
    headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  if (!res.ok) throw new Error('No se pudo consultar electrolineras.');
  const d = await res.json();
  return d.elements.map(e => ({ lat: e.lat, lng: e.lon, name: e.tags?.name || e.tags?.operator || 'Electrolinera', tags: e.tags || {} }));
}

// Animación suave de un marcador hacia una nueva posición.
export function moveMarker(marker, to, ms = 900) {
  const from = marker.getLatLng();
  const start = performance.now();
  const step = now => {
    const t = Math.min(1, (now - start) / ms);
    marker.setLatLng([from.lat + (to.lat - from.lat) * t, from.lng + (to.lng - from.lng) * t]);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
