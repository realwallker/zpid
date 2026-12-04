import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { optionalAuth, HttpError } from './http.js';
import authRoutes from './routes/auth.js';
import rideRoutes from './routes/rides.js';
import driverRoutes from './routes/driver.js';
import adminRoutes from './routes/admin.js';
import publicRoutes from './routes/public.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Limitador simple en memoria para login/registro (anti fuerza bruta).
  const hits = new Map();
  const limiter = (max, windowMs) => (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const e = hits.get(key) || { n: 0, t: now };
    if (now - e.t > windowMs) { e.n = 0; e.t = now; }
    e.n++; hits.set(key, e);
    if (e.n > max) return res.status(429).json({ error: 'Demasiados intentos. Espera un momento.' });
    next();
  };

  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.use('/api', optionalAuth);
  // El login limita intentos fallidos por IP+correo (ver routes/auth.js). Aquí, un tope amplio por IP:
  // muchas personas comparten IP (CGNAT móvil, wifi de un evento), así que no debe ser estricto.
  app.use(['/api/auth/register', '/api/auth/register-driver', '/api/waitlist', '/api/feedback'], limiter(120, 60 * 60 * 1000));
  app.use('/api/auth', authRoutes);
  app.use('/api/rides', rideRoutes);
  app.use('/api/driver', driverRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', publicRoutes);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ruta no encontrada')));

  app.use('/vendor/leaflet', express.static(path.join(root, 'node_modules/leaflet/dist'), { maxAge: '7d' }));
  app.use(express.static(path.join(root, 'public'), { extensions: ['html'] }));
  app.get('/track/:token', (_req, res) => res.sendFile(path.join(root, 'public/track.html')));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Error interno. Inténtalo de nuevo.' : err.message });
  });
  return app;
}
