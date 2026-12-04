import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, once, emitAck, QUITO } from './helpers.js';

let srv, admin, rider, driver, driverSock, riderSock;

before(async () => {
  srv = await startServer();
  admin = (await srv.api('/auth/login', { method: 'POST', body: { email: 'admin@test.ec', password: 'admin-pass-123' } })).token;
});
after(async () => { driverSock?.close(); riderSock?.close(); await srv.close(); });

test('config pública expone categorías y catálogo EV', async () => {
  const c = await srv.api('/config');
  assert.equal(c.status, 200);
  assert.deepEqual(c.categories.map(x => x.id), ['eco', 'confort', 'premium', 'xl']);
  assert.ok(c.evModels.length > 20);
});

test('registro de pasajero y validaciones', async () => {
  const bad = await srv.api('/auth/register', { method: 'POST', body: { name: 'A', email: 'x', password: '1' } });
  assert.equal(bad.status, 400);
  const r = await srv.api('/auth/register', { method: 'POST', body: {
    name: 'Ana Pasajera', email: 'ana@test.ec', phone: '0991234567', password: 'secreta123', city: 'Quito' } });
  assert.equal(r.status, 201);
  assert.equal(r.user.role, 'rider');
  rider = r.token;
  const dup = await srv.api('/auth/register', { method: 'POST', body: {
    name: 'Ana', email: 'ANA@test.ec', phone: '0991234567', password: 'secreta123' } });
  assert.equal(dup.status, 409);
});

test('conductor: solo 100% eléctrico, placa válida, requiere aprobación', async () => {
  const base = { name: 'Carlos Chofer', email: 'carlos@test.ec', phone: '0987654321', password: 'secreta123',
    cedula: '1712345678', vehicle_make: 'BYD', vehicle_model: 'Dolphin', vehicle_year: 2024, plate: 'PBA-1234', color: 'Blanco' };
  const hybrid = await srv.api('/auth/register-driver', { method: 'POST', body: { ...base, is_electric: false } });
  assert.equal(hybrid.status, 400);
  const badPlate = await srv.api('/auth/register-driver', { method: 'POST', body: { ...base, plate: '12', is_electric: true } });
  assert.equal(badPlate.status, 400);
  const r = await srv.api('/auth/register-driver', { method: 'POST', body: { ...base, is_electric: true } });
  assert.equal(r.status, 201, r.error);
  driver = r.token;

  const me = await srv.api('/auth/me', { token: driver });
  assert.equal(me.driver.status, 'pending');
  assert.equal(me.driver.category, 'eco');

  driverSock = await srv.socket(driver);
  const denied = await emitAck(driverSock, 'driver:online', QUITO.cerca);
  assert.equal(denied.ok, false);

  const ap = await srv.api(`/admin/drivers/${me.user.id}/status`, { method: 'POST', token: admin, body: { status: 'approved' } });
  assert.equal(ap.driver.status, 'approved');
  const ok = await emitAck(driverSock, 'driver:online', { ...QUITO.cerca, battery: 80 });
  assert.equal(ok.ok, true);
});

test('el pasajero no puede usar endpoints de admin', async () => {
  const r = await srv.api('/admin/stats', { token: rider });
  assert.equal(r.status, 403);
});

test('flujo completo de un viaje', async () => {
  const est = await srv.api('/rides/estimate', { method: 'POST', token: rider, body: { pickup: QUITO.carolina, dropoff: QUITO.centro } });
  assert.equal(est.status, 200, est.error);
  const eco = est.options.find(o => o.category === 'eco');
  assert.ok(eco.fare >= 2 && eco.fare < 10, `tarifa razonable: ${eco.fare}`);
  assert.equal(Math.round((eco.commission + eco.driver_earnings) * 100), Math.round(eco.fare * 100));

  // Nadie fuera de Ecuador.
  const out = await srv.api('/rides/estimate', { method: 'POST', token: rider, body: { pickup: { lat: 40, lng: -3 }, dropoff: QUITO.centro } });
  assert.equal(out.status, 400);

  riderSock = await srv.socket(rider);
  const offerP = once(driverSock, 'ride:offer');
  const created = await srv.api('/rides', { method: 'POST', token: rider, body: {
    pickup: QUITO.carolina, dropoff: QUITO.centro, category: 'eco', payment_method: 'cash' } });
  assert.equal(created.status, 201, created.error);
  assert.equal(created.drivers_notified, 1);
  const offer = await offerP;
  assert.equal(offer.id, created.ride.id);
  assert.equal(offer.rider_name, 'Ana');
  const peek = await srv.api(`/rides/${created.ride.id}`, { token: driver });
  assert.equal(peek.ride, undefined);
  assert.equal(peek.offer.rider_phone, undefined, 'la oferta no expone el teléfono del pasajero');

  const second = await srv.api('/rides', { method: 'POST', token: rider, body: { pickup: QUITO.carolina, dropoff: QUITO.centro, category: 'eco' } });
  assert.equal(second.status, 409);

  const id = created.ride.id;
  const acceptedP = once(riderSock, 'ride:update', r => r.status === 'accepted');
  const acc = await srv.api(`/rides/${id}/accept`, { method: 'POST', token: driver });
  assert.equal(acc.ride.status, 'accepted');
  const upd = await acceptedP;
  assert.equal(upd.plate, 'PBA-1234');

  const locP = once(riderSock, 'driver:location');
  driverSock.emit('driver:location', { lat: -0.184, lng: -78.485, battery: 79 });
  const loc = await locP;
  assert.equal(loc.ride_id, id);

  // Orden incorrecto de estados.
  assert.equal((await srv.api(`/rides/${id}/complete`, { method: 'POST', token: driver })).status, 409);
  assert.equal((await srv.api(`/rides/${id}/arrive`, { method: 'POST', token: driver })).ride.status, 'arrived');
  assert.equal((await srv.api(`/rides/${id}/start`, { method: 'POST', token: driver })).ride.status, 'in_progress');
  // Ya no se puede cancelar en curso.
  assert.equal((await srv.api(`/rides/${id}/cancel`, { method: 'POST', token: rider })).status, 409);
  const done = await srv.api(`/rides/${id}/complete`, { method: 'POST', token: driver });
  assert.equal(done.ride.status, 'completed');
  assert.ok(done.ride.co2_saved_kg > 0);
  assert.equal((await srv.api(`/rides/${id}/paid`, { method: 'POST', token: driver })).ride.paid, true);

  const rate = await srv.api(`/rides/${id}/rate`, { method: 'POST', token: rider, body: { stars: 5, comment: 'Excelente' } });
  assert.equal(rate.ride.driver_rating, 5);
  assert.equal((await srv.api(`/rides/${id}/rate`, { method: 'POST', token: rider, body: { stars: 4 } })).status, 409);
  await srv.api(`/rides/${id}/rate`, { method: 'POST', token: driver, body: { stars: 5 } });

  const earn = await srv.api('/driver/earnings', { token: driver });
  assert.equal(earn.all.rides, 1);
  assert.equal(earn.all.earnings, done.ride.driver_earnings);

  const track = await srv.api(`/track/${done.ride.share_token}`);
  assert.equal(track.ride.status, 'completed');
  assert.equal(track.ride.driver_phone, undefined, 'el enlace público no expone teléfonos');
});

test('cancelación por conductor vuelve a buscar y el pasajero puede cancelar', async () => {
  const created = await srv.api('/rides', { method: 'POST', token: rider, body: { pickup: QUITO.carolina, dropoff: QUITO.centro, category: 'eco' } });
  const id = created.ride.id;
  await srv.api(`/rides/${id}/accept`, { method: 'POST', token: driver });
  const rel = await srv.api(`/rides/${id}/cancel`, { method: 'POST', token: driver });
  assert.equal(rel.ride.status, 'requested');
  assert.equal(rel.ride.driver_id, null);
  // El conductor que lo soltó no vuelve a recibir la oferta.
  assert.equal((await srv.api('/rides/driver/offers', { token: driver })).offers.length, 0);
  const c = await srv.api(`/rides/${id}/cancel`, { method: 'POST', token: rider, body: { reason: 'Cambio de planes' } });
  assert.equal(c.ride.status, 'cancelled');
});

test('conductor Eco no recibe pedidos Premium', async () => {
  const created = await srv.api('/rides', { method: 'POST', token: rider, body: { pickup: QUITO.carolina, dropoff: QUITO.centro, category: 'premium' } });
  assert.equal(created.drivers_notified, 0);
  await srv.api(`/rides/${created.ride.id}/cancel`, { method: 'POST', token: rider });
});

test('beta privada: invitaciones y referidos', async () => {
  await srv.api('/admin/settings', { method: 'PUT', token: admin, body: { require_invite: true } });
  const body = { name: 'Beto', email: 'beto@test.ec', phone: '0991111111', password: 'secreta123' };
  assert.equal((await srv.api('/auth/register', { method: 'POST', body })).status, 403);
  const { codes } = await srv.api('/admin/invites', { method: 'POST', token: admin, body: { count: 1 } });
  const ok = await srv.api('/auth/register', { method: 'POST', body: { ...body, invite_code: codes[0] } });
  assert.equal(ok.status, 201);
  const reused = await srv.api('/auth/register', { method: 'POST', body: { ...body, email: 'beto2@test.ec', invite_code: codes[0] } });
  assert.equal(reused.status, 403);
  // El código de referido de un usuario también sirve como invitación.
  const ref = await srv.api('/auth/register', { method: 'POST', body: { ...body, email: 'beto3@test.ec', invite_code: ok.user.referral_code } });
  assert.equal(ref.status, 201);
  const me = await srv.api('/auth/me', { token: ok.token });
  assert.equal(me.referrals, 1);
  await srv.api('/admin/settings', { method: 'PUT', token: admin, body: { require_invite: false } });
});

test('lista de espera y feedback llegan al admin', async () => {
  const w = await srv.api('/waitlist', { method: 'POST', body: { kind: 'driver', name: 'Lucía', email: 'lucia@test.ec', city: 'Cuenca', vehicle: 'Kia EV6' } });
  assert.equal(w.status, 201);
  const f = await srv.api('/feedback', { method: 'POST', token: rider, body: { kind: 'bug', message: 'El mapa tarda en cargar', page: '/app' } });
  assert.equal(f.status, 201);
  const wl = await srv.api('/admin/waitlist', { token: admin });
  assert.equal(wl.waitlist[0].email, 'lucia@test.ec');
  const inv = await srv.api(`/admin/waitlist/${wl.waitlist[0].id}/invite`, { method: 'POST', token: admin });
  assert.match(inv.code, /^ZP-/);
  const fb = await srv.api('/admin/feedback', { token: admin });
  assert.equal(fb.feedback[0].user_email, 'ana@test.ec');
  const stats = await srv.api('/admin/stats', { token: admin });
  assert.equal(stats.rides.completed, 1);
});

test('login: bloquea tras varios intentos fallidos, sin afectar a otros correos', async () => {
  for (let i = 0; i < 8; i++) {
    assert.equal((await srv.api('/auth/login', { method: 'POST', body: { email: 'ana@test.ec', password: 'mala-clave' } })).status, 401);
  }
  assert.equal((await srv.api('/auth/login', { method: 'POST', body: { email: 'ana@test.ec', password: 'secreta123' } })).status, 429);
  assert.equal((await srv.api('/auth/login', { method: 'POST', body: { email: 'carlos@test.ec', password: 'secreta123' } })).status, 200);
});
