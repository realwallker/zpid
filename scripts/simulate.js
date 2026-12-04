// Simulador de conductores Zpid: crea conductores de prueba que se conectan, circulan,
// aceptan viajes y los completan automáticamente. Ideal para probar la app de pasajero
// cuando todavía no hay conductores reales.
//
// Uso: npm run simulate
// Variables: SIM_URL (http://localhost:3000), SIM_DRIVERS (5), SIM_LAT/SIM_LNG (centro de Quito),
//            SIM_SPEED_KMH (40), ADMIN_EMAIL, ADMIN_PASSWORD.
import { io } from 'socket.io-client';

const URL = process.env.SIM_URL || `http://localhost:${process.env.PORT || 3000}`;
const N = Number(process.env.SIM_DRIVERS || 5);
const CENTER = { lat: Number(process.env.SIM_LAT || -0.1807), lng: Number(process.env.SIM_LNG || -78.4678) };
const SPEED_KMH = Number(process.env.SIM_SPEED_KMH || 40);
const TICK_MS = 1000;
const ADMIN = { email: process.env.ADMIN_EMAIL || 'admin@zpid.ec', password: process.env.ADMIN_PASSWORD || 'zpid-admin-2026' };

const VEHICLES = [
  ['BYD', 'Dolphin', 'eco'], ['BYD', 'Yuan Plus / Atto 3', 'confort'], ['Tesla', 'Model 3', 'premium'],
  ['Kia', 'Niro EV', 'confort'], ['Nissan', 'Leaf', 'eco'], ['BYD', 'Tang EV', 'xl'], ['Hyundai', 'Ioniq 5', 'premium'],
  ['JAC', 'E-JS1', 'eco'], ['BYD', 'Seagull / Dolphin Mini', 'eco'], ['MG', 'MG4', 'confort'],
];
const NAMES = ['Andrea Simulada', 'Bruno Prueba', 'Carla Demo', 'Diego Test', 'Elena Beta', 'Fabián Bot', 'Gaby Sim', 'Hugo Demo', 'Inés Prueba', 'Jorge Beta'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (who, ...a) => console.log(`[${new Date().toLocaleTimeString('es-EC')}] ${who}:`, ...a);

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${URL}/api${path}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

function kmBetween(a, b) {
  const R = 6371, toR = d => d * Math.PI / 180;
  const h = Math.sin(toR(b.lat - a.lat) / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(toR(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const bearing = (a, b) => (Math.atan2(b.lng - a.lng, b.lat - a.lat) * 180 / Math.PI + 360) % 360;
const randomNear = (c, km) => ({ lat: c.lat + (Math.random() - .5) * km / 55, lng: c.lng + (Math.random() - .5) * km / 55 });

async function ensureDriver(i, adminToken) {
  const email = `sim${i + 1}@demo.zpid.ec`;
  const password = 'simulador-123';
  let auth;
  try {
    auth = await api('/auth/login', { method: 'POST', body: { email, password } });
  } catch {
    const [make, model, category] = VEHICLES[i % VEHICLES.length];
    // Si la beta exige invitación, el admin genera un código para el simulador.
    const { codes } = await api('/admin/invites', { method: 'POST', token: adminToken, body: { count: 1, note: 'simulador' } });
    auth = await api('/auth/register-driver', { method: 'POST', body: {
      name: NAMES[i % NAMES.length], email, password, phone: `09900000${String(i).padStart(2, '0')}`,
      cedula: `17000000${String(i).padStart(2, '0')}`, vehicle_make: make, vehicle_model: model, vehicle_year: 2024,
      plate: `SIM-${String(i + 1).padStart(4, '0')}`, color: ['Blanco', 'Gris', 'Azul', 'Negro'][i % 4],
      category, is_electric: true, invite_code: codes[0], city: 'Quito' } });
  }
  const me = await api('/auth/me', { token: auth.token });
  if (me.driver.status !== 'approved') {
    await api(`/admin/drivers/${me.user.id}/status`, { method: 'POST', token: adminToken, body: { status: 'approved', notes: 'Conductor simulado' } });
  }
  return { token: auth.token, id: me.user.id, name: me.user.name, vehicle: `${me.driver.vehicle_make} ${me.driver.vehicle_model}` };
}

class SimDriver {
  constructor(info) {
    Object.assign(this, info);
    this.pos = randomNear(CENTER, 6);
    this.target = randomNear(CENTER, 6);
    this.battery = 60 + Math.floor(Math.random() * 40);
    this.ride = null;
    this.busy = false;
    this.short = this.name.split(' ')[0];
  }

  async start() {
    this.socket = io(URL, { auth: { token: this.token }, transports: ['websocket'] });
    this.socket.on('connect', () => this.goOnline());
    this.socket.on('connect_error', e => log(this.short, 'error de conexión', e.message));
    this.socket.on('ride:offer', offer => this.onOffer(offer));
    this.socket.on('ride:update', ride => this.onUpdate(ride));
    setInterval(() => this.tick(), TICK_MS);
  }

  goOnline() {
    this.socket.emit('driver:online', { ...this.pos, battery: this.battery }, res => {
      if (!res?.ok) return log(this.short, 'no pudo conectarse:', res?.error);
      log(this.short, `en línea (${this.vehicle})`);
      res.offers.forEach(o => this.onOffer(o));
    });
  }

  async onOffer(offer) {
    if (this.busy) return;
    this.busy = true;
    await sleep(1500 + Math.random() * 3000); // "pensando"
    try {
      const { ride } = await api(`/rides/${offer.id}/accept`, { method: 'POST', token: this.token });
      log(this.short, `aceptó viaje #${ride.id} de ${ride.rider_name} → ${ride.dropoff_address || ''} ($${ride.fare})`);
      this.ride = ride;
      this.target = { lat: ride.pickup_lat, lng: ride.pickup_lng };
    } catch (e) {
      this.busy = false; // otro conductor lo tomó
      if (e.status !== 409) log(this.short, 'error al aceptar:', e.message);
    }
  }

  onUpdate(ride) {
    if (!this.ride || ride.id !== this.ride.id) return;
    if (['cancelled', 'expired'].includes(ride.status) || ride.driver_id !== this.id) {
      log(this.short, `viaje #${ride.id} cancelado`);
      this.ride = null; this.busy = false; this.target = randomNear(CENTER, 6);
    } else this.ride = ride;
  }

  async tick() {
    if (!this.socket?.connected) return;
    const step = SPEED_KMH / 3600 * (TICK_MS / 1000) * (this.ride ? 1 : 0.5); // km por tick
    const dist = kmBetween(this.pos, this.target);
    if (dist > step) {
      const f = step / dist;
      const heading = bearing(this.pos, this.target);
      this.pos = { lat: this.pos.lat + (this.target.lat - this.pos.lat) * f, lng: this.pos.lng + (this.target.lng - this.pos.lng) * f };
      this.battery = Math.max(5, this.battery - step * 0.15);
      this.socket.emit('driver:location', { ...this.pos, heading, battery: Math.round(this.battery) });
      return;
    }
    this.pos = { ...this.target };
    if (!this.ride) { this.target = randomNear(CENTER, 6); return; }
    if (this.stepping) return;
    this.stepping = true;
    try {
      const r = this.ride;
      if (r.status === 'accepted') {
        this.ride = (await api(`/rides/${r.id}/arrive`, { method: 'POST', token: this.token })).ride;
        log(this.short, `llegó al punto de partida (#${r.id})`);
        await sleep(4000);
        this.ride = (await api(`/rides/${r.id}/start`, { method: 'POST', token: this.token })).ride;
        log(this.short, `inició el viaje #${r.id}`);
        this.target = { lat: r.dropoff_lat, lng: r.dropoff_lng };
      } else if (r.status === 'in_progress') {
        const done = (await api(`/rides/${r.id}/complete`, { method: 'POST', token: this.token })).ride;
        await api(`/rides/${r.id}/paid`, { method: 'POST', token: this.token });
        await api(`/rides/${r.id}/rate`, { method: 'POST', token: this.token, body: { stars: 5 } }).catch(() => {});
        log(this.short, `completó el viaje #${r.id}: ganó $${done.driver_earnings}, evitó ${done.co2_saved_kg} kg CO₂`);
        this.ride = null; this.busy = false; this.target = randomNear(CENTER, 6);
      }
    } catch (e) {
      log(this.short, 'error:', e.message);
      this.ride = null; this.busy = false;
    } finally { this.stepping = false; }
  }
}

async function main() {
  console.log(`⚡ Simulador Zpid → ${URL} · ${N} conductores · centro ${CENTER.lat},${CENTER.lng}`);
  const { token: adminToken } = await api('/auth/login', { method: 'POST', body: ADMIN });
  for (let i = 0; i < N; i++) {
    const info = await ensureDriver(i, adminToken);
    await new SimDriver(info).start();
  }
  console.log('Conductores simulados listos. Abre /app, pide un viaje cerca de Quito y mira cómo lo atienden. Ctrl+C para salir.');
}

main().catch(e => { console.error('Error del simulador:', e.message); process.exit(1); });
