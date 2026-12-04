import { Router } from 'express';
import { getDb, getSetting, tx } from '../db.js';
import { hashPassword, verifyPassword, signToken, makeCode } from '../auth.js';
import { h, fail, str, email, phone, publicUser, requireAuth } from '../http.js';
import { EV_MODELS } from '../ev-catalog.js';
import { getCategories } from '../pricing.js';

const r = Router();

// Valida el código de invitación (beta cerrada) o de referido. Devuelve { inviteCode, invitedBy }.
function checkInvite(code) {
  const db = getDb();
  const required = getSetting('require_invite') === '1';
  const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!c) {
    if (required) fail(403, 'Zpid está en beta privada: necesitas un código de invitación.');
    return {};
  }
  const invite = db.prepare('SELECT * FROM invite_codes WHERE code = ?').get(c);
  if (invite) {
    if (invite.uses >= invite.max_uses) fail(403, 'Este código de invitación ya fue usado.');
    return { inviteCode: invite.code };
  }
  const referrer = db.prepare('SELECT id FROM users WHERE referral_code = ?').get(c);
  if (referrer) return { inviteCode: c, invitedBy: referrer.id };
  if (required) fail(403, 'Código de invitación inválido.');
  return {};
}

function createUser(role, body) {
  const db = getDb();
  const name = str(body.name, { name: 'nombre', min: 2, max: 80 });
  const mail = email(body.email);
  const tel = phone(body.phone);
  const password = str(body.password, { name: 'contraseña', min: 8, max: 100 });
  const cities = getSetting('cities').split(',');
  const city = cities.includes(body.city) ? body.city : cities[0];
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(mail)) fail(409, 'Ya existe una cuenta con ese correo.');
  const { inviteCode, invitedBy } = checkInvite(body.invite_code);

  let referral;
  do referral = makeCode(6); while (db.prepare('SELECT 1 FROM users WHERE referral_code = ?').get(referral));

  const id = db.prepare(`INSERT INTO users (role, name, email, phone, password_hash, city, referral_code, invited_by, invite_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(role, name, mail, tel, hashPassword(password), city, referral, invitedBy ?? null, inviteCode ?? null).lastInsertRowid;
  if (inviteCode && !invitedBy) db.prepare('UPDATE invite_codes SET uses = uses + 1 WHERE code = ?').run(inviteCode);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

r.post('/register', h((req, res) => {
  const user = tx(() => createUser('rider', req.body));
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

r.post('/register-driver', h((req, res) => {
  const b = req.body;
  const categories = getCategories().map(c => c.id);
  const make = str(b.vehicle_make, { name: 'marca', max: 40 });
  const model = str(b.vehicle_model, { name: 'modelo', max: 60 });
  const plate = str(b.plate, { name: 'placa', min: 6, max: 10 }).toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]{3}-?\d{3,4}$/.test(plate)) fail(400, 'Placa inválida (formato ecuatoriano, ej. PBA-1234)');
  const year = Number(b.vehicle_year);
  if (!Number.isInteger(year) || year < 2012 || year > new Date().getFullYear() + 1) fail(400, 'Año del vehículo inválido');
  if (b.is_electric !== true) fail(400, 'Zpid solo acepta vehículos 100% eléctricos (no híbridos).');
  const known = EV_MODELS.find(m => m.make === make && m.model === model);
  const category = categories.includes(b.category) ? b.category : (known?.category || 'eco');

  const user = tx(() => {
    if (getDb().prepare('SELECT 1 FROM drivers WHERE plate = ?').get(plate)) fail(409, 'Ya hay un conductor registrado con esa placa.');
    const u = createUser('driver', b);
    getDb().prepare(`INSERT INTO drivers (user_id, cedula, license_number, vehicle_make, vehicle_model, vehicle_year, plate, color, category, range_km)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      u.id,
      str(b.cedula, { name: 'cédula', min: 10, max: 13 }),
      str(b.license_number, { name: 'licencia', required: false, max: 20 }),
      make, model, year, plate,
      str(b.color, { name: 'color', required: false, max: 30 }),
      category,
      Number(b.range_km) || known?.range_km || null,
    );
    return u;
  });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

// Intentos fallidos de login por IP+correo (anti fuerza bruta).
const failedLogins = new Map();
const MAX_FAILS = 8;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

r.post('/login', h((req, res) => {
  const mail = email(req.body.email);
  const key = `${req.ip}|${mail}`;
  const now = Date.now();
  const f = failedLogins.get(key);
  if (f && now - f.t < FAIL_WINDOW_MS && f.n >= MAX_FAILS) fail(429, 'Demasiados intentos fallidos. Espera 15 minutos.');
  const user = getDb().prepare('SELECT * FROM users WHERE email = ?').get(mail);
  if (!user || !verifyPassword(String(req.body.password || ''), user.password_hash)) {
    const cur = f && now - f.t < FAIL_WINDOW_MS ? f : { n: 0, t: now };
    cur.n++; failedLogins.set(key, cur);
    if (failedLogins.size > 10000) failedLogins.clear();
    fail(401, 'Correo o contraseña incorrectos.');
  }
  failedLogins.delete(key);
  if (user.status !== 'active') fail(403, 'Tu cuenta está suspendida. Escríbenos a soporte.');
  res.json({ token: signToken(user), user: publicUser(user) });
}));

r.get('/me', requireAuth(), h((req, res) => {
  const out = { user: publicUser(req.user) };
  if (req.user.role === 'driver') out.driver = getDb().prepare('SELECT * FROM drivers WHERE user_id = ?').get(req.user.id);
  const stats = getDb().prepare(`SELECT COUNT(*) AS rides, COALESCE(SUM(co2_saved_kg),0) AS co2, COALESCE(SUM(distance_km),0) AS km
    FROM rides WHERE status = 'completed' AND ${req.user.role === 'driver' ? 'driver_id' : 'rider_id'} = ?`).get(req.user.id);
  out.stats = stats;
  out.referrals = getDb().prepare('SELECT COUNT(*) AS n FROM users WHERE invited_by = ?').get(req.user.id).n;
  res.json(out);
}));

r.patch('/me', requireAuth(), h((req, res) => {
  const db = getDb();
  const name = req.body.name !== undefined ? str(req.body.name, { name: 'nombre', min: 2, max: 80 }) : req.user.name;
  const tel = req.body.phone !== undefined ? phone(req.body.phone) : req.user.phone;
  db.prepare('UPDATE users SET name = ?, phone = ? WHERE id = ?').run(name, tel, req.user.id);
  if (req.body.new_password) {
    if (!verifyPassword(String(req.body.current_password || ''), req.user.password_hash)) fail(400, 'La contraseña actual no es correcta.');
    const p = str(req.body.new_password, { name: 'contraseña', min: 8, max: 100 });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(p), req.user.id);
  }
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
}));

export default r;
