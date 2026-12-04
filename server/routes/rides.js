import { Router } from 'express';
import crypto from 'node:crypto';
import { getDb, tx } from '../db.js';
import { h, fail, point, requireAuth, str } from '../http.js';
import { getRoute, isInEcuador } from '../geo.js';
import { getCategories, getCategory, computeFare, co2Saved, round2 } from '../pricing.js';
import {
  ACTIVE_SQL, rideView, activeRideFor, emitRideUpdate, dispatchRide, revokeOffer,
  declineOffer, resetDeclines, offersForDriver, nearbyDrivers, onlineDrivers,
} from '../realtime.js';

const r = Router();

function loadRide(id) {
  const ride = rideView(Number(id));
  if (!ride) fail(404, 'Viaje no encontrado.');
  return ride;
}

function assertParty(ride, user) {
  if (user.role === 'admin') return;
  if (ride.rider_id !== user.id && ride.driver_id !== user.id) fail(403, 'Este viaje no es tuyo.');
}

function parseTrip(body) {
  const pickup = point(body.pickup, 'origen');
  const dropoff = point(body.dropoff, 'destino');
  if (!isInEcuador(pickup) || !isInEcuador(dropoff)) fail(400, 'Por ahora Zpid solo opera dentro de Ecuador.');
  return { pickup, dropoff };
}

// --- Pasajero ---

r.post('/estimate', requireAuth(), h(async (req, res) => {
  const { pickup, dropoff } = parseTrip(req.body);
  const route = await getRoute(pickup, dropoff);
  if (route.distanceKm < 0.3) fail(400, 'El destino está demasiado cerca del origen.');
  if (route.distanceKm > 150) fail(400, 'Viajes de más de 150 km aún no están disponibles.');
  const options = getCategories().map(c => ({
    category: c.id, name: c.name, description: c.description, seats: c.seats,
    ...computeFare(c, route.distanceKm, route.durationMin),
  }));
  res.json({
    distance_km: round2(route.distanceKm), duration_min: Math.round(route.durationMin),
    co2_saved_kg: co2Saved(route.distanceKm), geometry: route.geometry, route_source: route.source, options,
  });
}));

r.post('/', requireAuth('rider'), h(async (req, res) => {
  const { pickup, dropoff } = parseTrip(req.body);
  const category = getCategory(req.body.category);
  if (!category) fail(400, 'Categoría inválida.');
  const payment = ['cash', 'transfer'].includes(req.body.payment_method) ? req.body.payment_method : 'cash';
  const notes = str(req.body.notes, { name: 'nota', required: false, max: 200 });
  const route = await getRoute(pickup, dropoff);
  if (route.distanceKm < 0.3) fail(400, 'El destino está demasiado cerca del origen.');
  const price = computeFare(category, route.distanceKm, route.durationMin);

  const id = tx(() => {
    if (getDb().prepare(`SELECT 1 FROM rides WHERE rider_id = ? AND status IN ${ACTIVE_SQL}`).get(req.user.id)) {
      fail(409, 'Ya tienes un viaje en curso.');
    }
    return getDb().prepare(`INSERT INTO rides (rider_id, category, status,
      pickup_lat, pickup_lng, pickup_address, dropoff_lat, dropoff_lng, dropoff_address,
      distance_km, duration_min, route_source, fare, commission, driver_earnings, co2_saved_kg,
      payment_method, share_token, notes)
      VALUES (?, ?, 'requested', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.user.id, category.id,
      pickup.lat, pickup.lng, pickup.address, dropoff.lat, dropoff.lng, dropoff.address,
      round2(route.distanceKm), Math.round(route.durationMin), route.source,
      price.fare, price.commission, price.driver_earnings, co2Saved(route.distanceKm),
      payment, crypto.randomBytes(12).toString('base64url'), notes,
    ).lastInsertRowid;
  });
  const notified = dispatchRide(Number(id));
  const ride = emitRideUpdate(Number(id));
  res.status(201).json({ ride, drivers_notified: notified.length });
}));

r.get('/active', requireAuth(), h((req, res) => {
  res.json({ ride: activeRideFor(req.user.id, req.user.role) });
}));

r.get('/', requireAuth(), h((req, res) => {
  const col = req.user.role === 'driver' ? 'driver_id' : 'rider_id';
  const rows = getDb().prepare(`SELECT id FROM rides WHERE ${col} = ? ORDER BY id DESC LIMIT 50`).all(req.user.id);
  res.json({ rides: rows.map(x => rideView(x.id)) });
}));

r.get('/nearby-drivers', requireAuth(), h((req, res) => {
  const p = point({ lat: req.query.lat, lng: req.query.lng }, 'posición');
  res.json({ drivers: nearbyDrivers(p) });
}));

r.get('/:id', requireAuth(), h((req, res) => {
  const ride = loadRide(req.params.id);
  // Un conductor puede ver la oferta (datos limitados, sin contacto) de un viaje que aún busca conductor.
  if (req.user.role === 'driver' && ride.status === 'requested' && ride.rider_id !== req.user.id) {
    const offer = offersForDriver(req.user.id).find(o => o.id === ride.id);
    if (!offer) fail(404, 'Viaje no disponible.');
    return res.json({ offer });
  }
  assertParty(ride, req.user);
  res.json({ ride });
}));

r.post('/:id/cancel', requireAuth(), h((req, res) => {
  const ride = loadRide(req.params.id);
  assertParty(ride, req.user);
  const reason = str(req.body.reason, { name: 'motivo', required: false, max: 200 });

  if (req.user.role === 'driver') {
    // El conductor libera el viaje: vuelve a buscarse otro conductor.
    if (!['accepted', 'arrived'].includes(ride.status)) fail(409, 'Ya no puedes cancelar este viaje.');
    getDb().prepare(`UPDATE rides SET status = 'requested', driver_id = NULL, accepted_at = NULL, arrived_at = NULL,
      requested_at = datetime('now') WHERE id = ?`).run(ride.id);
    declineOffer(ride.id, req.user.id);
    emitRideUpdate(ride.id);
    dispatchRide(ride.id);
    return res.json({ ride: rideView(ride.id) });
  }

  if (!['requested', 'accepted', 'arrived'].includes(ride.status)) fail(409, 'Este viaje ya no se puede cancelar.');
  getDb().prepare(`UPDATE rides SET status = 'cancelled', cancelled_at = datetime('now'), cancelled_by = ?, cancel_reason = ? WHERE id = ?`)
    .run(req.user.role, reason, ride.id);
  revokeOffer(ride.id);
  res.json({ ride: emitRideUpdate(ride.id) });
}));


r.post('/:id/rate', requireAuth('rider', 'driver'), h((req, res) => {
  const ride = loadRide(req.params.id);
  assertParty(ride, req.user);
  if (ride.status !== 'completed') fail(409, 'Solo puedes calificar viajes completados.');
  const stars = Number(req.body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) fail(400, 'La calificación debe ser de 1 a 5 estrellas.');
  const comment = str(req.body.comment, { name: 'comentario', required: false, max: 300 });
  const db = getDb();
  tx(() => {
    if (req.user.id === ride.rider_id) {
      if (ride.driver_rating) fail(409, 'Ya calificaste este viaje.');
      db.prepare('UPDATE rides SET driver_rating = ?, driver_comment = ? WHERE id = ?').run(stars, comment, ride.id);
      db.prepare('UPDATE users SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE id = ?').run(stars, ride.driver_id);
    } else {
      if (ride.rider_rating) fail(409, 'Ya calificaste este viaje.');
      db.prepare('UPDATE rides SET rider_rating = ?, rider_comment = ? WHERE id = ?').run(stars, comment, ride.id);
      db.prepare('UPDATE users SET rating_sum = rating_sum + ?, rating_count = rating_count + 1 WHERE id = ?').run(stars, ride.rider_id);
    }
  });
  res.json({ ride: rideView(ride.id) });
}));

// --- Conductor ---

r.get('/driver/offers', requireAuth('driver'), h((req, res) => {
  res.json({ online: onlineDrivers.has(req.user.id), offers: offersForDriver(req.user.id) });
}));

r.post('/:id/accept', requireAuth('driver'), h((req, res) => {
  const rideId = Number(req.params.id);
  if (!onlineDrivers.has(req.user.id)) fail(409, 'Conéctate antes de aceptar viajes.');
  tx(() => {
    if (getDb().prepare(`SELECT 1 FROM rides WHERE driver_id = ? AND status IN ('accepted','arrived','in_progress')`).get(req.user.id)) {
      fail(409, 'Ya tienes un viaje en curso.');
    }
    const ride = getDb().prepare('SELECT rider_id, category FROM rides WHERE id = ?').get(rideId);
    if (!ride) fail(404, 'Viaje no encontrado.');
    if (ride.rider_id === req.user.id) fail(409, 'No puedes aceptar tu propio viaje.');
    // Actualización atómica: solo el primer conductor gana.
    const changed = getDb().prepare(`UPDATE rides SET status = 'accepted', driver_id = ?, accepted_at = datetime('now')
      WHERE id = ? AND status = 'requested'`).run(req.user.id, rideId).changes;
    if (!changed) fail(409, 'Otro conductor ya tomó este viaje o fue cancelado.');
  });
  revokeOffer(rideId);
  res.json({ ride: emitRideUpdate(rideId) });
}));

r.post('/:id/decline', requireAuth('driver'), h((req, res) => {
  declineOffer(Number(req.params.id), req.user.id);
  res.json({ ok: true });
}));

function driverTransition(from, to, stampCol) {
  return h((req, res) => {
    const ride = loadRide(req.params.id);
    if (ride.driver_id !== req.user.id) fail(403, 'Este viaje no está asignado a ti.');
    if (ride.status !== from) fail(409, `Acción no válida en estado "${ride.status}".`);
    getDb().prepare(`UPDATE rides SET status = ?, ${stampCol} = datetime('now') WHERE id = ? AND status = ?`).run(to, ride.id, from);
    if (to === 'completed') resetDeclines(ride.id);
    res.json({ ride: emitRideUpdate(ride.id) });
  });
}

r.post('/:id/arrive', requireAuth('driver'), driverTransition('accepted', 'arrived', 'arrived_at'));
r.post('/:id/start', requireAuth('driver'), driverTransition('arrived', 'in_progress', 'started_at'));
r.post('/:id/complete', requireAuth('driver'), driverTransition('in_progress', 'completed', 'completed_at'));

r.post('/:id/paid', requireAuth('driver'), h((req, res) => {
  const ride = loadRide(req.params.id);
  if (ride.driver_id !== req.user.id) fail(403, 'Este viaje no está asignado a ti.');
  if (ride.status !== 'completed') fail(409, 'El viaje aún no termina.');
  getDb().prepare('UPDATE rides SET paid = 1 WHERE id = ?').run(ride.id);
  res.json({ ride: emitRideUpdate(ride.id) });
}));

export default r;
