import { verifyToken } from './auth.js';
import { getDb } from './db.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

// Envuelve handlers async para que los errores lleguen al middleware de errores.
export const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function optionalAuth(req, _res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) {
    try {
      const { sub } = verifyToken(token);
      const user = getDb().prepare('SELECT * FROM users WHERE id = ?').get(sub);
      if (user && user.status === 'active') req.user = user;
    } catch { /* token inválido: se ignora */ }
  }
  next();
}

export const requireAuth = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Inicia sesión para continuar.'));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, 'No tienes permiso para esta acción.'));
  next();
};

// Validación mínima de campos.
export function str(v, { name, min = 1, max = 200, required = true } = {}) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) { if (required) fail(400, `Falta el campo: ${name}`); return null; }
  if (s.length < min || s.length > max) fail(400, `${name}: debe tener entre ${min} y ${max} caracteres`);
  return s;
}
export function email(v) {
  const s = str(v, { name: 'correo', max: 160 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(400, 'Correo electrónico inválido');
  return s;
}
export function phone(v, required = true) {
  const s = str(v, { name: 'teléfono', max: 20, required });
  if (s && !/^\+?[0-9 ]{7,15}$/.test(s)) fail(400, 'Teléfono inválido (ej. 0991234567)');
  return s;
}
export function point(v, name) {
  const lat = Number(v?.lat), lng = Number(v?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, `Ubicación inválida: ${name}`);
  return { lat, lng, address: typeof v.address === 'string' ? v.address.slice(0, 200) : null };
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, role: u.role, name: u.name, email: u.email, phone: u.phone, city: u.city,
    referral_code: u.referral_code, status: u.status, created_at: u.created_at,
    rating_avg: u.rating_count ? Math.round((u.rating_sum / u.rating_count) * 100) / 100 : null,
    rating_count: u.rating_count,
  };
}
