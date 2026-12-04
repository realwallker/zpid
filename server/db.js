// Base de datos SQLite integrada en Node (node:sqlite). Sin dependencias nativas.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { hashPassword, makeCode } from './auth.js';
import { DEFAULT_CATEGORIES } from './ev-catalog.js';

let db;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('rider','driver','admin')),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  city TEXT DEFAULT 'Quito',
  referral_code TEXT UNIQUE,
  invited_by INTEGER REFERENCES users(id),
  invite_code TEXT,
  rating_sum INTEGER NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS drivers (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
  cedula TEXT,
  license_number TEXT,
  vehicle_make TEXT NOT NULL,
  vehicle_model TEXT NOT NULL,
  vehicle_year INTEGER,
  plate TEXT NOT NULL,
  color TEXT,
  category TEXT NOT NULL,
  range_km INTEGER,
  admin_notes TEXT,
  approved_at TEXT,
  last_lat REAL,
  last_lng REAL,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  base_fare REAL NOT NULL,
  per_km REAL NOT NULL,
  per_min REAL NOT NULL,
  minimum_fare REAL NOT NULL,
  seats INTEGER NOT NULL DEFAULT 4,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS rides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id INTEGER NOT NULL REFERENCES users(id),
  driver_id INTEGER REFERENCES users(id),
  category TEXT NOT NULL REFERENCES categories(id),
  status TEXT NOT NULL CHECK (status IN ('requested','accepted','arrived','in_progress','completed','cancelled','expired')),
  pickup_lat REAL NOT NULL, pickup_lng REAL NOT NULL, pickup_address TEXT,
  dropoff_lat REAL NOT NULL, dropoff_lng REAL NOT NULL, dropoff_address TEXT,
  distance_km REAL NOT NULL,
  duration_min REAL NOT NULL,
  route_source TEXT,
  fare REAL NOT NULL,
  commission REAL NOT NULL,
  driver_earnings REAL NOT NULL,
  co2_saved_kg REAL NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','transfer')),
  paid INTEGER NOT NULL DEFAULT 0,
  share_token TEXT NOT NULL UNIQUE,
  notes TEXT,
  requested_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT, arrived_at TEXT, started_at TEXT, completed_at TEXT, cancelled_at TEXT,
  cancelled_by TEXT, cancel_reason TEXT,
  rider_rating INTEGER, rider_comment TEXT,
  driver_rating INTEGER, driver_comment TEXT
);
CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status);
CREATE INDEX IF NOT EXISTS idx_rides_rider ON rides(rider_id);
CREATE INDEX IF NOT EXISTS idx_rides_driver ON rides(driver_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY COLLATE NOCASE,
  note TEXT,
  max_uses INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS waitlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('rider','driver')),
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  phone TEXT,
  city TEXT,
  vehicle TEXT,
  invited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(email, kind)
);

CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  kind TEXT NOT NULL DEFAULT 'idea' CHECK (kind IN ('bug','idea','safety','other')),
  message TEXT NOT NULL,
  page TEXT,
  user_agent TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const DEFAULT_SETTINGS = {
  commission_rate: '0.15',      // 15% para Zpid, 85% para el conductor
  require_invite: '0',          // 1 = beta cerrada, se necesita código de invitación
  search_radius_km: '8',
  co2_kg_per_km: '0.17',        // CO2 evitado vs. un auto a gasolina promedio
  cities: 'Quito,Guayaquil,Cuenca',
};

export function openDb(file = config.dbPath) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  seed();
  return db;
}

export function getDb() {
  if (!db) throw new Error('DB no inicializada');
  return db;
}

function seed() {
  const insSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

  const insCat = db.prepare(`INSERT OR IGNORE INTO categories
    (id, name, description, base_fare, per_km, per_min, minimum_fare, seats, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  DEFAULT_CATEGORIES.forEach((c, i) =>
    insCat.run(c.id, c.name, c.description, c.base_fare, c.per_km, c.per_min, c.minimum_fare, c.seats, i));

  const admin = db.prepare('SELECT id FROM users WHERE email = ?').get(config.adminEmail);
  if (!admin) {
    db.prepare(`INSERT INTO users (role, name, email, password_hash, referral_code)
      VALUES ('admin', 'Administrador Zpid', ?, ?, ?)`)
      .run(config.adminEmail, hashPassword(config.adminPassword), makeCode(6));
    console.log(`[zpid] Admin creado: ${config.adminEmail}`);
  }
}

export function getSetting(key) {
  return getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}
export function getNumberSetting(key) {
  return Number(getSetting(key));
}
export function setSetting(key, value) {
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}
export function allSettings() {
  return Object.fromEntries(getDb().prepare('SELECT key, value FROM settings').all().map(r => [r.key, r.value]));
}

// Ejecuta fn dentro de una transacción.
export function tx(fn) {
  const d = getDb();
  d.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}
