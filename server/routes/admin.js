import { Router } from 'express';
import { getDb, allSettings, setSetting } from '../db.js';
import { makeCode } from '../auth.js';
import { h, fail, requireAuth, publicUser, str } from '../http.js';
import { getCategories } from '../pricing.js';
import { onlineDrivers, rideView, ACTIVE_SQL, setDriverOffline, emitRideUpdate, revokeOffer } from '../realtime.js';

const r = Router();
r.use(requireAuth('admin'));

r.get('/stats', h((_req, res) => {
  const db = getDb();
  const one = sql => db.prepare(sql).get();
  res.json({
    users: one(`SELECT
      SUM(role='rider') AS riders, SUM(role='driver') AS drivers,
      SUM(created_at >= datetime('now','-7 days')) AS new_7d FROM users WHERE role != 'admin'`),
    drivers: one(`SELECT SUM(status='pending') AS pending, SUM(status='approved') AS approved,
      SUM(status='rejected') AS rejected, SUM(status='suspended') AS suspended FROM drivers`),
    online_drivers: onlineDrivers.size,
    rides: one(`SELECT COUNT(*) AS total,
      SUM(status='completed') AS completed, SUM(status='cancelled') AS cancelled, SUM(status='expired') AS expired,
      SUM(status IN ${ACTIVE_SQL}) AS active,
      ROUND(COALESCE(SUM(CASE WHEN status='completed' THEN fare END),0),2) AS gmv,
      ROUND(COALESCE(SUM(CASE WHEN status='completed' THEN commission END),0),2) AS revenue,
      ROUND(COALESCE(SUM(CASE WHEN status='completed' THEN co2_saved_kg END),0),1) AS co2,
      ROUND(COALESCE(SUM(CASE WHEN status='completed' THEN distance_km END),0),1) AS km
      FROM rides`),
    rides_by_day: db.prepare(`SELECT date(requested_at,'-5 hours') AS day, COUNT(*) AS requested, SUM(status='completed') AS completed
      FROM rides WHERE requested_at >= datetime('now','-14 days') GROUP BY day ORDER BY day`).all(),
    waitlist: one(`SELECT SUM(kind='rider') AS riders, SUM(kind='driver') AS drivers, SUM(invited=0) AS pending FROM waitlist`),
    feedback_open: one(`SELECT COUNT(*) AS n FROM feedback WHERE status='open'`).n,
  });
}));

r.get('/live', h((_req, res) => {
  const db = getDb();
  const drivers = [...onlineDrivers.entries()].map(([id, l]) => {
    const u = db.prepare(`SELECT u.name, d.plate, d.vehicle_model, d.category FROM users u JOIN drivers d ON d.user_id = u.id WHERE u.id = ?`).get(id);
    return { id, lat: l.lat, lng: l.lng, battery: l.battery, ...u };
  });
  const rides = db.prepare(`SELECT id FROM rides WHERE status IN ${ACTIVE_SQL} ORDER BY id DESC`).all().map(x => rideView(x.id));
  res.json({ drivers, rides });
}));

// --- Conductores ---
r.get('/drivers', h((req, res) => {
  const status = req.query.status;
  const rows = getDb().prepare(`SELECT d.*, u.name, u.email, u.phone, u.city, u.created_at, u.status AS user_status,
      CASE WHEN u.rating_count > 0 THEN ROUND(1.0*u.rating_sum/u.rating_count,2) END AS rating_avg,
      (SELECT COUNT(*) FROM rides WHERE driver_id = u.id AND status='completed') AS completed_rides
    FROM drivers d JOIN users u ON u.id = d.user_id
    ${status ? 'WHERE d.status = ?' : ''} ORDER BY u.created_at DESC`).all(...(status ? [status] : []));
  res.json({ drivers: rows.map(d => ({ ...d, online: onlineDrivers.has(d.user_id) })) });
}));

r.post('/drivers/:id/status', h((req, res) => {
  const status = req.body.status;
  if (!['pending', 'approved', 'rejected', 'suspended'].includes(status)) fail(400, 'Estado inválido');
  const id = Number(req.params.id);
  const db = getDb();
  const notes = str(req.body.notes, { name: 'notas', required: false, max: 500 });
  const changed = db.prepare(`UPDATE drivers SET status = ?, admin_notes = COALESCE(?, admin_notes),
    approved_at = CASE WHEN ? = 'approved' THEN datetime('now') ELSE approved_at END WHERE user_id = ?`)
    .run(status, notes, status, id).changes;
  if (!changed) fail(404, 'Conductor no encontrado');
  if (status !== 'approved') setDriverOffline(id);
  if (req.body.category && getCategories().some(c => c.id === req.body.category)) {
    db.prepare('UPDATE drivers SET category = ? WHERE user_id = ?').run(req.body.category, id);
  }
  res.json({ driver: db.prepare('SELECT * FROM drivers WHERE user_id = ?').get(id) });
}));

// --- Usuarios ---
r.get('/users', h((req, res) => {
  const q = `%${String(req.query.q || '').trim()}%`;
  const rows = getDb().prepare(`SELECT u.*, (SELECT COUNT(*) FROM rides WHERE rider_id = u.id) AS rides,
      (SELECT COUNT(*) FROM users x WHERE x.invited_by = u.id) AS referrals
    FROM users u WHERE (u.name LIKE ? OR u.email LIKE ? OR IFNULL(u.phone,'') LIKE ?) ORDER BY u.id DESC LIMIT 200`).all(q, q, q);
  res.json({ users: rows.map(u => ({ ...publicUser(u), rides: u.rides, referrals: u.referrals, invite_code: u.invite_code })) });
}));

r.post('/users/:id/status', h((req, res) => {
  const status = req.body.status === 'blocked' ? 'blocked' : 'active';
  const id = Number(req.params.id);
  if (id === req.user.id) fail(400, 'No puedes bloquear tu propia cuenta.');
  getDb().prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
  if (status === 'blocked') setDriverOffline(id);
  res.json({ ok: true });
}));

// --- Viajes ---
r.get('/rides', h((req, res) => {
  const status = req.query.status;
  const rows = getDb().prepare(`SELECT id FROM rides ${status ? 'WHERE status = ?' : ''} ORDER BY id DESC LIMIT 200`)
    .all(...(status ? [status] : []));
  res.json({ rides: rows.map(x => rideView(x.id)) });
}));

r.post('/rides/:id/cancel', h((req, res) => {
  const id = Number(req.params.id);
  const changed = getDb().prepare(`UPDATE rides SET status='cancelled', cancelled_at=datetime('now'), cancelled_by='admin',
    cancel_reason=? WHERE id = ? AND status IN ${ACTIVE_SQL}`).run(str(req.body.reason, { name: 'motivo', required: false }), id).changes;
  if (!changed) fail(409, 'El viaje no está activo.');
  revokeOffer(id);
  res.json({ ride: emitRideUpdate(id) });
}));

// --- Configuración y tarifas ---
r.get('/settings', h((_req, res) => res.json({ settings: allSettings(), categories: getCategories({ includeInactive: true }) })));

r.put('/settings', h((req, res) => {
  const b = req.body;
  if (b.commission_rate !== undefined) {
    const v = Number(b.commission_rate);
    if (!(v >= 0 && v <= 0.5)) fail(400, 'La comisión debe estar entre 0 y 0.5');
    setSetting('commission_rate', v);
  }
  if (b.require_invite !== undefined) setSetting('require_invite', b.require_invite ? '1' : '0');
  if (b.search_radius_km !== undefined) {
    const v = Number(b.search_radius_km);
    if (!(v >= 1 && v <= 50)) fail(400, 'Radio entre 1 y 50 km');
    setSetting('search_radius_km', v);
  }
  if (b.cities !== undefined) {
    const list = String(b.cities).split(',').map(s => s.trim()).filter(Boolean);
    if (!list.length) fail(400, 'Indica al menos una ciudad');
    setSetting('cities', list.join(','));
  }
  res.json({ settings: allSettings() });
}));

r.put('/categories/:id', h((req, res) => {
  const fields = ['base_fare', 'per_km', 'per_min', 'minimum_fare'];
  const db = getDb();
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
  if (!cat) fail(404, 'Categoría no encontrada');
  const next = { ...cat };
  for (const f of fields) if (req.body[f] !== undefined) {
    const v = Number(req.body[f]);
    if (!(v >= 0 && v < 100)) fail(400, `Valor inválido: ${f}`);
    next[f] = v;
  }
  if (req.body.active !== undefined) next.active = req.body.active ? 1 : 0;
  if (req.body.description !== undefined) next.description = str(req.body.description, { name: 'descripción', max: 200 });
  db.prepare(`UPDATE categories SET base_fare=?, per_km=?, per_min=?, minimum_fare=?, active=?, description=? WHERE id=?`)
    .run(next.base_fare, next.per_km, next.per_min, next.minimum_fare, next.active, next.description, cat.id);
  res.json({ categories: getCategories({ includeInactive: true }) });
}));

// --- Comunidad: invitaciones, lista de espera, feedback ---
r.get('/invites', h((_req, res) => {
  res.json({ invites: getDb().prepare('SELECT * FROM invite_codes ORDER BY created_at DESC LIMIT 300').all() });
}));

r.post('/invites', h((req, res) => {
  const count = Math.min(Math.max(Number(req.body.count) || 1, 1), 100);
  const maxUses = Math.min(Math.max(Number(req.body.max_uses) || 1, 1), 1000);
  const note = str(req.body.note, { name: 'nota', required: false, max: 100 });
  const ins = getDb().prepare('INSERT INTO invite_codes (code, note, max_uses) VALUES (?, ?, ?)');
  const codes = [];
  for (let i = 0; i < count; i++) { const c = `ZP-${makeCode(6)}`; ins.run(c, note, maxUses); codes.push(c); }
  res.status(201).json({ codes });
}));

r.get('/waitlist', h((req, res) => {
  const kind = req.query.kind;
  res.json({ waitlist: getDb().prepare(`SELECT * FROM waitlist ${kind ? 'WHERE kind = ?' : ''} ORDER BY id DESC LIMIT 500`)
    .all(...(kind ? [kind] : [])) });
}));

r.post('/waitlist/:id/invite', h((req, res) => {
  const db = getDb();
  const w = db.prepare('SELECT * FROM waitlist WHERE id = ?').get(Number(req.params.id));
  if (!w) fail(404, 'No encontrado');
  const code = `ZP-${makeCode(6)}`;
  db.prepare('INSERT INTO invite_codes (code, note, max_uses) VALUES (?, ?, 1)').run(code, `Lista de espera: ${w.email}`);
  db.prepare('UPDATE waitlist SET invited = 1 WHERE id = ?').run(w.id);
  res.json({ code, entry: { ...w, invited: 1 } });
}));

r.get('/feedback', h((_req, res) => {
  res.json({ feedback: getDb().prepare(`SELECT f.*, u.name AS user_name, u.email AS user_email, u.role AS user_role
    FROM feedback f LEFT JOIN users u ON u.id = f.user_id ORDER BY f.status = 'done', f.id DESC LIMIT 300`).all() });
}));

r.post('/feedback/:id/status', h((req, res) => {
  getDb().prepare('UPDATE feedback SET status = ? WHERE id = ?').run(req.body.status === 'done' ? 'done' : 'open', Number(req.params.id));
  res.json({ ok: true });
}));

export default r;
