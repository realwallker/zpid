import { Router } from 'express';
import { getDb } from '../db.js';
import { h, requireAuth, fail, str } from '../http.js';
import { onlineDrivers } from '../realtime.js';

const r = Router();
r.use(requireAuth('driver'));

r.get('/profile', h((req, res) => {
  const driver = getDb().prepare('SELECT * FROM drivers WHERE user_id = ?').get(req.user.id);
  if (!driver) fail(404, 'Perfil de conductor no encontrado.');
  res.json({ driver, online: onlineDrivers.has(req.user.id) });
}));

// Cambiar datos del vehículo obliga a una nueva revisión.
r.patch('/vehicle', h((req, res) => {
  const db = getDb();
  const d = db.prepare('SELECT * FROM drivers WHERE user_id = ?').get(req.user.id);
  if (!d) fail(404, 'Perfil de conductor no encontrado.');
  const color = str(req.body.color, { name: 'color', required: false, max: 30 }) ?? d.color;
  const range = Number(req.body.range_km) || d.range_km;
  db.prepare('UPDATE drivers SET color = ?, range_km = ? WHERE user_id = ?').run(color, range, req.user.id);
  res.json({ driver: db.prepare('SELECT * FROM drivers WHERE user_id = ?').get(req.user.id) });
}));

r.get('/earnings', h((req, res) => {
  const db = getDb();
  const q = (since) => db.prepare(`SELECT COUNT(*) AS rides, COALESCE(SUM(fare),0) AS gross, COALESCE(SUM(driver_earnings),0) AS earnings,
    COALESCE(SUM(commission),0) AS commission, COALESCE(SUM(distance_km),0) AS km, COALESCE(SUM(co2_saved_kg),0) AS co2,
    COALESCE(SUM(CASE WHEN payment_method='cash' THEN fare ELSE 0 END),0) AS cash_collected
    FROM rides WHERE driver_id = ? AND status = 'completed' AND completed_at >= ${since}`).get(req.user.id);
  const days = db.prepare(`SELECT date(completed_at, '-5 hours') AS day, COUNT(*) AS rides, ROUND(SUM(driver_earnings),2) AS earnings
    FROM rides WHERE driver_id = ? AND status = 'completed' AND completed_at >= datetime('now','-14 days')
    GROUP BY day ORDER BY day`).all(req.user.id);
  // Fechas en hora de Ecuador (UTC-5).
  res.json({
    today: q(`datetime(date('now','-5 hours'), '+5 hours')`),
    week: q(`datetime('now','-7 days')`),
    month: q(`datetime('now','-30 days')`),
    all: q(`'1970-01-01'`),
    days,
  });
}));

export default r;
