import { Router } from 'express';
import { getDb, getSetting } from '../db.js';
import { config } from '../config.js';
import { h, fail, str, email, phone } from '../http.js';
import { getCategories } from '../pricing.js';
import { EV_MODELS } from '../ev-catalog.js';
import { publicRideView, rideView, onlineDrivers } from '../realtime.js';

const r = Router();

r.get('/config', (_req, res) => {
  res.json({
    tileUrl: config.tileUrl,
    tileAttribution: config.tileAttribution,
    requireInvite: getSetting('require_invite') === '1',
    cities: getSetting('cities').split(','),
    categories: getCategories().map(({ id, name, description, seats, base_fare, per_km, per_min, minimum_fare }) =>
      ({ id, name, description, seats, base_fare, per_km, per_min, minimum_fare })),
    evModels: EV_MODELS,
    commissionRate: Number(getSetting('commission_rate')),
  });
});

r.get('/stats', (_req, res) => {
  const db = getDb();
  const rides = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(co2_saved_kg),0) AS co2, COALESCE(SUM(distance_km),0) AS km
    FROM rides WHERE status = 'completed'`).get();
  res.json({
    completed_rides: rides.n,
    co2_saved_kg: Math.round(rides.co2),
    electric_km: Math.round(rides.km),
    approved_drivers: db.prepare(`SELECT COUNT(*) AS n FROM drivers WHERE status = 'approved'`).get().n,
    community: db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role != 'admin'`).get().n
      + db.prepare(`SELECT COUNT(*) AS n FROM waitlist`).get().n,
    online_drivers: onlineDrivers.size,
  });
});

r.post('/waitlist', h((req, res) => {
  const b = req.body;
  const kind = b.kind === 'driver' ? 'driver' : 'rider';
  const row = {
    name: str(b.name, { name: 'nombre', min: 2, max: 80 }),
    email: email(b.email),
    phone: phone(b.phone, false),
    city: str(b.city, { name: 'ciudad', required: false, max: 40 }),
    vehicle: kind === 'driver' ? str(b.vehicle, { name: 'vehículo', required: false, max: 80 }) : null,
  };
  const info = getDb().prepare(`INSERT INTO waitlist (kind, name, email, phone, city, vehicle) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(email, kind) DO UPDATE SET name = excluded.name, phone = excluded.phone, city = excluded.city, vehicle = excluded.vehicle`)
    .run(kind, row.name, row.email, row.phone, row.city, row.vehicle);
  const position = getDb().prepare('SELECT COUNT(*) AS n FROM waitlist WHERE kind = ?').get(kind).n;
  res.status(201).json({ ok: true, position, updated: !info.changes });
}));

r.post('/feedback', h((req, res) => {
  const kind = ['bug', 'idea', 'safety', 'other'].includes(req.body.kind) ? req.body.kind : 'other';
  const message = str(req.body.message, { name: 'mensaje', min: 3, max: 2000 });
  getDb().prepare('INSERT INTO feedback (user_id, kind, message, page, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(req.user?.id ?? null, kind, message, String(req.body.page || '').slice(0, 200), String(req.get('user-agent') || '').slice(0, 300));
  res.status(201).json({ ok: true });
}));

r.get('/track/:token', h((req, res) => {
  const row = getDb().prepare('SELECT id FROM rides WHERE share_token = ?').get(String(req.params.token));
  if (!row) fail(404, 'Enlace de seguimiento no válido.');
  res.json({ ride: publicRideView(rideView(row.id)) });
}));

export default r;
