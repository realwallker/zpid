// Configuración central. Todo se puede sobreescribir con variables de entorno.
import crypto from 'node:crypto';

const env = process.env;

export const config = {
  port: Number(env.PORT || 3000),
  dbPath: env.DB_PATH || './data/zpid.db',
  jwtSecret: env.JWT_SECRET || (() => {
    const s = crypto.randomBytes(32).toString('hex');
    if (env.NODE_ENV === 'production') {
      console.warn('[zpid] ADVERTENCIA: JWT_SECRET no definido; las sesiones se perderán al reiniciar.');
    }
    return s;
  })(),
  jwtExpiresIn: env.JWT_EXPIRES_IN || '30d',
  adminEmail: env.ADMIN_EMAIL || 'admin@zpid.ec',
  adminPassword: env.ADMIN_PASSWORD || 'zpid-admin-2026',
  // Servidor de rutas OSRM. Vacío = usar estimación en línea recta (sin red).
  osrmUrl: env.OSRM_URL ?? 'https://router.project-osrm.org',
  // Plantilla de teselas del mapa (Leaflet).
  tileUrl: env.TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  tileAttribution: env.TILE_ATTRIBUTION || '&copy; OpenStreetMap contributors',
  // Segundos que un viaje espera conductor antes de expirar.
  searchTimeoutSec: Number(env.SEARCH_TIMEOUT_SEC || 180),
  // Segundos de gracia antes de desconectar a un conductor que perdió el socket.
  offlineGraceSec: Number(env.OFFLINE_GRACE_SEC || 45),
};

if (env.NODE_ENV === 'production' && !env.ADMIN_PASSWORD) {
  console.warn('[zpid] ADVERTENCIA: usando la contraseña de admin por defecto. Define ADMIN_PASSWORD.');
}
