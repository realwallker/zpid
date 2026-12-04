// Tiempo real: conductores en línea, despacho de viajes y notificaciones por Socket.IO.
import { Server } from 'socket.io';
import { getDb, getNumberSetting } from './db.js';
import { verifyToken } from './auth.js';
import { config } from './config.js';
import { haversineKm, isValidPoint } from './geo.js';
import { driverCanServe } from './ev-catalog.js';

let io;

// userId -> { lat, lng, heading, battery, category, sockets:Set, offlineTimer, updatedAt }
export const onlineDrivers = new Map();
// rideId -> Set(driverId) que rechazaron la oferta
const declined = new Map();

const ACTIVE_STATUSES = ['requested', 'accepted', 'arrived', 'in_progress'];
export const ACTIVE_SQL = `('${ACTIVE_STATUSES.join("','")}')`;

// ---------- Vistas de datos ----------

export function rideView(id) {
  const r = getDb().prepare(`
    SELECT r.*,
      ru.name AS rider_name, ru.phone AS rider_phone,
      CASE WHEN ru.rating_count > 0 THEN ROUND(1.0 * ru.rating_sum / ru.rating_count, 2) END AS rider_rating_avg,
      du.name AS driver_name, du.phone AS driver_phone,
      CASE WHEN du.rating_count > 0 THEN ROUND(1.0 * du.rating_sum / du.rating_count, 2) END AS driver_rating_avg,
      d.vehicle_make, d.vehicle_model, d.vehicle_year, d.plate, d.color, d.category AS driver_category,
      c.name AS category_name
    FROM rides r
    JOIN users ru ON ru.id = r.rider_id
    LEFT JOIN users du ON du.id = r.driver_id
    LEFT JOIN drivers d ON d.user_id = r.driver_id
    LEFT JOIN categories c ON c.id = r.category
    WHERE r.id = ?`).get(id);
  if (!r) return null;
  const view = { ...r, paid: !!r.paid };
  const live = r.driver_id && onlineDrivers.get(r.driver_id);
  if (live) view.driver_location = { lat: live.lat, lng: live.lng, heading: live.heading, battery: live.battery };
  return view;
}

// Vista pública para el enlace de seguimiento compartido (sin teléfonos ni datos sensibles).
export function publicRideView(ride) {
  return {
    id: ride.id, status: ride.status, category_name: ride.category_name,
    pickup_lat: ride.pickup_lat, pickup_lng: ride.pickup_lng, pickup_address: ride.pickup_address,
    dropoff_lat: ride.dropoff_lat, dropoff_lng: ride.dropoff_lng, dropoff_address: ride.dropoff_address,
    driver_name: ride.driver_name?.split(' ')[0], vehicle_make: ride.vehicle_make, vehicle_model: ride.vehicle_model,
    plate: ride.plate, color: ride.color, rider_name: ride.rider_name?.split(' ')[0],
    driver_location: ride.driver_location, started_at: ride.started_at, completed_at: ride.completed_at,
  };
}

export function activeRideFor(userId, role) {
  const col = role === 'driver' ? 'driver_id' : 'rider_id';
  const row = getDb().prepare(`SELECT id FROM rides WHERE ${col} = ? AND status IN ${ACTIVE_SQL} ORDER BY id DESC LIMIT 1`).get(userId);
  return row ? rideView(row.id) : null;
}

function driverProfile(userId) {
  return getDb().prepare(`SELECT d.*, u.status AS user_status FROM drivers d JOIN users u ON u.id = d.user_id WHERE d.user_id = ?`).get(userId);
}

function driverIsBusy(driverId) {
  return !!getDb().prepare(`SELECT 1 FROM rides WHERE driver_id = ? AND status IN ('accepted','arrived','in_progress')`).get(driverId);
}

// ---------- Emisión de eventos ----------

export function emitRideUpdate(rideId) {
  const ride = rideView(rideId);
  if (!ride || !io) return ride;
  io.to(`user:${ride.rider_id}`).emit('ride:update', ride);
  if (ride.driver_id) io.to(`user:${ride.driver_id}`).emit('ride:update', ride);
  io.to(`track:${ride.share_token}`).emit('track:update', publicRideView(ride));
  io.to('admins').emit('admin:ride', { id: ride.id, status: ride.status });
  return ride;
}

function offerPayload(ride, driver) {
  const pickupKm = haversineKm(driver, { lat: ride.pickup_lat, lng: ride.pickup_lng });
  return {
    id: ride.id, category: ride.category, category_name: ride.category_name,
    pickup_lat: ride.pickup_lat, pickup_lng: ride.pickup_lng, pickup_address: ride.pickup_address,
    dropoff_lat: ride.dropoff_lat, dropoff_lng: ride.dropoff_lng, dropoff_address: ride.dropoff_address,
    distance_km: ride.distance_km, duration_min: ride.duration_min,
    fare: ride.fare, driver_earnings: ride.driver_earnings, payment_method: ride.payment_method,
    rider_name: ride.rider_name?.split(' ')[0], rider_rating_avg: ride.rider_rating_avg,
    pickup_distance_km: Math.round(pickupKm * 10) / 10, requested_at: ride.requested_at,
  };
}

// ¿Puede este conductor recibir esta oferta?
function eligible(driverId, live, ride, radiusKm) {
  if (declined.get(ride.id)?.has(driverId)) return false;
  if (driverId === ride.rider_id) return false;
  if (!driverCanServe(live.category, ride.category)) return false;
  return haversineKm(live, { lat: ride.pickup_lat, lng: ride.pickup_lng }) <= radiusKm;
}

// Envía la oferta del viaje a los conductores elegibles más cercanos.
export function dispatchRide(rideId) {
  const ride = rideView(rideId);
  if (!ride || ride.status !== 'requested' || !io) return [];
  const radius = getNumberSetting('search_radius_km');
  const candidates = [...onlineDrivers.entries()]
    .filter(([id, live]) => eligible(id, live, ride, radius) && !driverIsBusy(id))
    .map(([id, live]) => ({ id, live, km: haversineKm(live, { lat: ride.pickup_lat, lng: ride.pickup_lng }) }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 8);
  for (const c of candidates) io.to(`user:${c.id}`).emit('ride:offer', offerPayload(ride, c.live));
  return candidates.map(c => c.id);
}

// Ofertas abiertas para un conductor (al conectarse o recargar la app).
export function offersForDriver(driverId) {
  const live = onlineDrivers.get(driverId);
  if (!live || driverIsBusy(driverId)) return [];
  const radius = getNumberSetting('search_radius_km');
  const rows = getDb().prepare(`SELECT id FROM rides WHERE status = 'requested' ORDER BY id`).all();
  return rows.map(r => rideView(r.id))
    .filter(ride => eligible(driverId, live, ride, radius))
    .map(ride => offerPayload(ride, live));
}

export function revokeOffer(rideId) {
  io?.emit('ride:offer_revoked', { id: rideId });
  declined.delete(rideId);
}

export function declineOffer(rideId, driverId) {
  if (!declined.has(rideId)) declined.set(rideId, new Set());
  declined.get(rideId).add(driverId);
}

export function resetDeclines(rideId) {
  declined.delete(rideId);
}

// ---------- Conductores en línea ----------

export function setDriverOnline(userId, data) {
  const prof = driverProfile(userId);
  if (!prof || prof.status !== 'approved' || prof.user_status !== 'active') {
    throw Object.assign(new Error('Tu cuenta de conductor aún no está aprobada.'), { status: 403 });
  }
  if (!isValidPoint(data)) throw Object.assign(new Error('Ubicación inválida'), { status: 400 });
  const prev = onlineDrivers.get(userId);
  if (prev?.offlineTimer) clearTimeout(prev.offlineTimer);
  const live = {
    sockets: prev?.sockets || new Set(),
    lat: data.lat, lng: data.lng,
    heading: data.heading ?? null, battery: data.battery ?? prev?.battery ?? null,
    category: prof.category, updatedAt: Date.now(), offlineTimer: null,
  };
  onlineDrivers.set(userId, live);
  persistDriverLocation(userId, live);
  return live;
}

export function setDriverOffline(userId) {
  const live = onlineDrivers.get(userId);
  if (live?.offlineTimer) clearTimeout(live.offlineTimer);
  onlineDrivers.delete(userId);
  io?.to(`user:${userId}`).emit('driver:status', { online: false });
}

function persistDriverLocation(userId, live) {
  getDb().prepare(`UPDATE drivers SET last_lat = ?, last_lng = ?, last_seen_at = datetime('now') WHERE user_id = ?`)
    .run(live.lat, live.lng, userId);
}

export function updateDriverLocation(userId, data) {
  const live = onlineDrivers.get(userId);
  if (!live || !isValidPoint(data)) return;
  live.lat = data.lat; live.lng = data.lng;
  if (data.heading != null) live.heading = data.heading;
  if (data.battery != null) live.battery = data.battery;
  const now = Date.now();
  if (now - live.updatedAt > 15000) persistDriverLocation(userId, live);
  live.updatedAt = now;

  const active = getDb().prepare(`SELECT id, rider_id, share_token FROM rides WHERE driver_id = ? AND status IN ('accepted','arrived','in_progress')`).get(userId);
  if (active) {
    const loc = { ride_id: active.id, lat: live.lat, lng: live.lng, heading: live.heading, battery: live.battery };
    io.to(`user:${active.rider_id}`).emit('driver:location', loc);
    io.to(`track:${active.share_token}`).emit('driver:location', loc);
  }
}

// Autos cercanos (posición aproximada, sin identidad) para el mapa del pasajero.
export function nearbyDrivers(point, radiusKm = 5) {
  const out = [];
  for (const [id, live] of onlineDrivers) {
    const km = haversineKm(point, live);
    if (km <= radiusKm && !driverIsBusy(id)) {
      out.push({ lat: Math.round(live.lat * 2000) / 2000, lng: Math.round(live.lng * 2000) / 2000, category: live.category });
    }
  }
  return out.slice(0, 30);
}

// ---------- Expiración de búsquedas ----------

function expireStaleRequests() {
  const rows = getDb().prepare(`SELECT id FROM rides WHERE status = 'requested'
    AND requested_at <= datetime('now', ?)`).all(`-${config.searchTimeoutSec} seconds`);
  for (const { id } of rows) {
    const changed = getDb().prepare(`UPDATE rides SET status = 'expired', cancelled_at = datetime('now')
      WHERE id = ? AND status = 'requested'`).run(id).changes;
    if (changed) { revokeOffer(id); emitRideUpdate(id); }
  }
}

// ---------- Socket.IO ----------

export function initRealtime(httpServer) {
  io = new Server(httpServer, { cors: { origin: false } });

  io.use((socket, next) => {
    const { token, trackToken } = socket.handshake.auth || {};
    if (trackToken) { socket.data.trackToken = String(trackToken); return next(); }
    try {
      const payload = verifyToken(token);
      const user = getDb().prepare('SELECT id, role, status FROM users WHERE id = ?').get(payload.sub);
      if (!user || user.status !== 'active') return next(new Error('unauthorized'));
      socket.data.user = user;
      next();
    } catch { next(new Error('unauthorized')); }
  });

  io.on('connection', socket => {
    if (socket.data.trackToken) {
      const ride = getDb().prepare('SELECT id FROM rides WHERE share_token = ?').get(socket.data.trackToken);
      if (ride) socket.join(`track:${socket.data.trackToken}`);
      return;
    }
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    if (user.role === 'admin') socket.join('admins');

    if (user.role === 'driver') {
      const live = onlineDrivers.get(user.id);
      if (live) {
        live.sockets.add(socket.id);
        if (live.offlineTimer) { clearTimeout(live.offlineTimer); live.offlineTimer = null; }
      }
      socket.emit('driver:status', { online: !!live });

      socket.on('driver:online', (data, ack) => {
        try {
          const l = setDriverOnline(user.id, data || {});
          l.sockets.add(socket.id);
          ack?.({ ok: true, offers: offersForDriver(user.id) });
        } catch (e) { ack?.({ ok: false, error: e.message }); }
      });
      socket.on('driver:offline', (_d, ack) => {
        if (driverIsBusy(user.id)) return ack?.({ ok: false, error: 'Termina tu viaje actual antes de desconectarte.' });
        setDriverOffline(user.id);
        ack?.({ ok: true });
      });
      socket.on('driver:location', data => updateDriverLocation(user.id, data || {}));

      socket.on('disconnect', () => {
        const l = onlineDrivers.get(user.id);
        if (!l) return;
        l.sockets.delete(socket.id);
        if (l.sockets.size === 0 && !l.offlineTimer) {
          l.offlineTimer = setTimeout(() => {
            const cur = onlineDrivers.get(user.id);
            if (cur && cur.sockets.size === 0 && !driverIsBusy(user.id)) onlineDrivers.delete(user.id);
            else if (cur) cur.offlineTimer = null;
          }, config.offlineGraceSec * 1000);
          l.offlineTimer.unref?.();
        }
      });
    }
  });

  const timer = setInterval(expireStaleRequests, 10000);
  timer.unref?.();
  return io;
}

export function getIo() { return io; }
