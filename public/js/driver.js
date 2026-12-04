/* global L */
import { api, session, connectSocket, logout, getConfig } from './api.js';
import { $, esc, money, km, toast, modal, BOLT_SVG, STATUS_LABEL, STATUS_PILL, PAY_LABEL, fmtDate, feedbackButton, registerSW } from './ui.js';
import { createMap, icons, getPosition, nearbyChargers, moveMarker, QUITO } from './map.js';
import { renderAuth } from './auth-view.js';

const root = $('#root');
const OFFER_SECONDS = 30;
const state = { online: false, offers: new Map(), ride: null, pos: null, battery: Number(localStorage.getItem('zpid_battery') || 80), manualPos: false };
let map, socket, meMarker, rideMarkers = [], routeLine, chargerLayer, watchId, lastSent = 0;

registerSW();
start();

async function start() {
  if (!session.token || !session.user) return renderDriverAuth();
  if (session.user.role === 'rider') { location.href = '/app'; return; }
  const { driver } = await api('/driver/profile').catch(e => { toast(e.message, 'err'); return {}; });
  if (!driver) return;
  if (driver.status !== 'approved') return renderPending(driver);

  renderShell(driver);
  map = await createMap($('#map'));
  chargerLayer = L.layerGroup().addTo(map);
  map.on('click', e => { if (state.manualPos) setPosition({ lat: e.latlng.lat, lng: e.latlng.lng }); });
  feedbackButton(api);

  socket = connectSocket();
  socket.on('connect', () => { if (state.online && state.pos) goOnline(true); refresh(); });
  socket.on('driver:status', s => { if (!s.online && state.online && !state.ride) { state.online = false; renderIdle(); syncSwitch(); } });
  socket.on('ride:offer', offer => addOffer(offer));
  socket.on('ride:offer_revoked', ({ id }) => { if (state.offers.delete(id)) renderIdle(); });
  socket.on('ride:update', ride => onRideUpdate(ride));

  startGeolocation();
}

async function renderDriverAuth() {
  const cfg = await getConfig();
  const models = cfg.evModels.map((m, i) => `<option value="${i}">${esc(m.make)} ${esc(m.model)}</option>`).join('');
  const thisYear = new Date().getFullYear();
  renderAuth(root, {
    role: 'driver', title: 'Maneja tu eléctrico con Zpid',
    subtitle: `Gana el ${Math.round((1 - cfg.commissionRate) * 100)}% de cada viaje. Solo vehículos 100% eléctricos.`,
    registerExtra: `
      <h3 style="margin:1.2rem 0 0">Tu vehículo eléctrico</h3>
      <label>Marca y modelo</label><select name="model_idx" required>${models}</select>
      <div class="row">
        <div><label>Año</label><input name="vehicle_year" type="number" min="2012" max="${thisYear + 1}" value="${thisYear - 1}" required></div>
        <div><label>Placa</label><input name="plate" required placeholder="PBA-1234" style="text-transform:uppercase"></div>
      </div>
      <div class="row">
        <div><label>Color</label><input name="color" placeholder="Blanco"></div>
        <div><label>Cédula</label><input name="cedula" required minlength="10" maxlength="13" inputmode="numeric"></div>
      </div>
      <label>N.º de licencia (opcional)</label><input name="license_number" maxlength="20">
      <label class="check"><input type="checkbox" name="is_electric" required> <span>Confirmo que mi vehículo es <b>100% eléctrico</b> (no híbrido) y tengo licencia vigente.</span></label>`,
    onRegisterData(d) {
      const m = cfg.evModels[Number(d.model_idx)];
      return { ...d, vehicle_make: m.make, vehicle_model: m.model, vehicle_year: Number(d.vehicle_year), range_km: m.range_km, is_electric: d.is_electric === 'on' };
    },
    onDone: () => start(),
  });
}

function renderPending(d) {
  const info = {
    pending: ['⏳ Estamos revisando tu solicitud', 'Te contactaremos por WhatsApp para verificar tu licencia, matrícula y el vehículo. Normalmente toma 1-3 días.'],
    rejected: ['Solicitud no aprobada', d.admin_notes || 'Escríbenos si crees que es un error.'],
    suspended: ['Cuenta suspendida', d.admin_notes || 'Comunícate con soporte para más información.'],
  }[d.status];
  root.innerHTML = `<div class="auth-wrap"><div class="card">
    <a class="brand" href="/"><span class="bolt">${BOLT_SVG}</span>Zpid</a>
    <h2 style="margin-top:1rem">${info[0]}</h2><p class="muted">${esc(info[1])}</p>
    <dl class="kv"><dt>Vehículo</dt><dd>${esc(d.vehicle_make)} ${esc(d.vehicle_model)} ${d.vehicle_year}</dd><dt>Placa</dt><dd><span class="plate">${esc(d.plate)}</span></dd><dt>Categoría</dt><dd>${esc(d.category)}</dd></dl>
    <div class="row" style="margin-top:1.2rem"><button class="btn" id="btn-reload">Actualizar</button><button class="btn ghost" id="btn-logout">Salir</button></div>
  </div></div>`;
  $('#btn-reload').onclick = () => location.reload();
  $('#btn-logout').onclick = logout;
}

function renderShell(driver) {
  root.innerHTML = `
    <div class="app">
      <header class="topbar">
        <a class="brand" href="/conductor"><span class="bolt">${BOLT_SVG}</span>Zpid</a>
        <div class="actions">
          <span id="online-label" class="muted" style="font-size:.9rem">Desconectado</span>
          <label class="switch"><input type="checkbox" id="sw-online"><span></span></label>
          <button class="btn sm ghost" id="btn-menu">☰</button>
        </div>
      </header>
      <div id="map"></div>
      <section class="sheet" id="sheet"></section>
    </div>`;
  state.driver = driver;
  $('#sw-online').onchange = e => (e.target.checked ? goOnline() : goOffline());
  $('#btn-menu').onclick = showMenu;
  renderIdle();
}

function syncSwitch() {
  const sw = $('#sw-online');
  if (sw) sw.checked = state.online;
  const l = $('#online-label');
  if (l) { l.textContent = state.online ? 'En línea' : 'Desconectado'; l.style.color = state.online ? 'var(--accent)' : ''; }
}

// ---------------- Ubicación ----------------

function startGeolocation() {
  if (!navigator.geolocation) return enableManualPos();
  watchId = navigator.geolocation.watchPosition(
    p => { state.manualPos = false; setPosition({ lat: p.coords.latitude, lng: p.coords.longitude, heading: p.coords.heading }); },
    () => enableManualPos(),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
  getPosition().catch(() => enableManualPos());
}

function enableManualPos() {
  if (state.manualPos) return;
  state.manualPos = true;
  if (!state.pos) { map.setView(QUITO, 14); }
  toast('No tenemos tu GPS. Modo manual: toca el mapa para fijar tu ubicación.', 'err', 6000);
  renderIdle();
}

function setPosition(p) {
  const first = !state.pos;
  state.pos = { lat: p.lat, lng: p.lng, heading: p.heading ?? null };
  if (!meMarker) meMarker = L.marker([p.lat, p.lng], { icon: icons.car(p.heading), zIndexOffset: 1000 }).addTo(map);
  else moveMarker(meMarker, p, 600);
  if (first) map.setView([p.lat, p.lng], 15);
  const now = Date.now();
  if (state.online && now - lastSent > 3000) {
    lastSent = now;
    socket.emit('driver:location', { ...state.pos, battery: state.battery });
  }
  if (first && !state.ride) renderIdle();
}

// ---------------- En línea / desconectado ----------------

function goOnline(silent = false) {
  if (!state.pos) { toast('Primero necesitamos tu ubicación (activa el GPS o toca el mapa).', 'err'); syncSwitch(); return; }
  socket.emit('driver:online', { ...state.pos, battery: state.battery }, res => {
    if (!res?.ok) { state.online = false; syncSwitch(); return toast(res?.error || 'No se pudo conectar', 'err'); }
    state.online = true; syncSwitch();
    state.offers.clear();
    res.offers.forEach(o => addOffer(o, true));
    if (!silent) toast('Estás en línea. Te avisaremos cuando haya viajes ⚡');
    if (!state.ride) renderIdle();
  });
}

function goOffline() {
  socket.emit('driver:offline', null, res => {
    if (!res?.ok) { toast(res?.error || 'Error', 'err'); state.online = true; return syncSwitch(); }
    state.online = false; state.offers.clear(); syncSwitch(); renderIdle();
  });
}

async function refresh() {
  try {
    const [{ ride }, { online, offers }] = await Promise.all([api('/rides/active'), api('/rides/driver/offers')]);
    if (online && !state.online) { state.online = true; syncSwitch(); }
    if (ride) onRideUpdate(ride);
    else { state.offers.clear(); offers.forEach(o => addOffer(o, true)); if (state.ride && !['completed'].includes(state.ride.status)) state.ride = null; if (!state.ride) renderIdle(); }
  } catch (e) { toast(e.message, 'err'); }
}

// ---------------- Ofertas ----------------

function addOffer(offer, quiet = false) {
  if (state.ride && state.ride.status !== 'completed') return;
  offer.receivedAt = Date.now();
  state.offers.set(offer.id, offer);
  if (!quiet) {
    navigator.vibrate?.([300, 150, 300]);
    beep();
    if (document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('Zpid: nuevo viaje', { body: `${money(offer.fare)} · ${offer.pickup_address || ''}` });
    }
  }
  renderIdle();
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
    g.gain.setValueAtTime(.2, ctx.currentTime); g.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .5);
    o.start(); o.stop(ctx.currentTime + .5);
  } catch { /* sin audio */ }
}

let offerTicker;
function renderIdle() {
  if (state.ride && state.ride.status !== 'completed') return;
  if (state.ride?.status === 'completed') return renderCompleted();
  clearRideLayers();
  const s = $('#sheet');
  if (!s) return;
  clearInterval(offerTicker);
  const offers = [...state.offers.values()].filter(o => Date.now() - o.receivedAt < OFFER_SECONDS * 1000);
  const batteryLow = state.battery < 20;

  s.innerHTML = `
    ${state.online
      ? `<div class="status-line"><span class="pulse"></span>${offers.length ? `${offers.length} viaje(s) disponible(s)` : 'Buscando viajes…'}</div>`
      : `<div class="status-line">Estás desconectado</div><p class="muted">Activa el interruptor para recibir viajes.</p>`}
    ${state.manualPos ? '<p class="pill warn" style="margin:.3rem 0">Modo manual: toca el mapa para fijar tu ubicación</p>' : ''}
    <div id="offers">${offers.map(offerHtml).join('')}</div>
    <label>🔋 Batería del vehículo: <b id="bat-val">${state.battery}%</b></label>
    <input type="range" id="in-battery" min="0" max="100" step="5" value="${state.battery}">
    ${batteryLow ? '<p class="pill bad" style="margin-top:.5rem">Batería baja: considera cargar antes de aceptar viajes largos.</p>' : ''}
    <div class="row" style="margin-top:.8rem">
      <button class="btn" id="btn-chargers">⚡ Electrolineras cerca</button>
      <button class="btn" id="btn-earnings">💰 Ganancias</button>
    </div>`;
  $('#in-battery').oninput = e => { $('#bat-val').textContent = e.target.value + '%'; };
  $('#in-battery').onchange = e => {
    state.battery = Number(e.target.value); localStorage.setItem('zpid_battery', state.battery);
    if (state.online && state.pos) socket.emit('driver:location', { ...state.pos, battery: state.battery });
    renderIdle();
  };
  $('#btn-chargers').onclick = showChargers;
  $('#btn-earnings').onclick = showEarnings;
  s.querySelectorAll('[data-accept]').forEach(b => b.onclick = () => acceptOffer(Number(b.dataset.accept)));
  s.querySelectorAll('[data-decline]').forEach(b => b.onclick = () => declineOffer(Number(b.dataset.decline)));

  if (offers.length) {
    offerTicker = setInterval(() => {
      let expired = false;
      for (const o of offers) {
        const left = OFFER_SECONDS - (Date.now() - o.receivedAt) / 1000;
        const bar = s.querySelector(`[data-timer="${o.id}"]`);
        if (bar) bar.style.width = `${Math.max(0, left / OFFER_SECONDS * 100)}%`;
        if (left <= 0) { state.offers.delete(o.id); expired = true; }
      }
      if (expired) renderIdle();
    }, 1000);
    previewOffer(offers[0]);
  }
}

function offerHtml(o) {
  return `
    <div class="offer">
      <div class="top" style="display:flex;justify-content:space-between;align-items:center">
        <div><div class="fare">${money(o.driver_earnings)}</div><small class="muted">Ganas · tarifa ${money(o.fare)} · ${PAY_LABEL[o.payment_method]}</small></div>
        <span class="pill blue">${esc(o.category_name)}</span>
      </div>
      <dl class="kv" style="margin-top:.5rem">
        <dt>Recoger a</dt><dd>${o.pickup_distance_km} km de ti</dd>
        <dt>🟢 Origen</dt><dd>${esc(o.pickup_address || '')}</dd>
        <dt>🟦 Destino</dt><dd>${esc(o.dropoff_address || '')}</dd>
        <dt>Viaje</dt><dd>${km(o.distance_km)} · ~${o.duration_min} min</dd>
        <dt>Pasajero</dt><dd>${esc(o.rider_name)} ${o.rider_rating_avg ? `★ ${o.rider_rating_avg}` : ''}</dd>
      </dl>
      <div class="row" style="margin-top:.7rem"><button class="btn ghost" data-decline="${o.id}">Rechazar</button><button class="btn primary" data-accept="${o.id}">Aceptar</button></div>
      <div class="timer" data-timer="${o.id}" style="width:100%"></div>
    </div>`;
}

function previewOffer(o) {
  clearRideLayers();
  rideMarkers.push(L.marker([o.pickup_lat, o.pickup_lng], { icon: icons.pickup() }).addTo(map));
  rideMarkers.push(L.marker([o.dropoff_lat, o.dropoff_lng], { icon: icons.dropoff() }).addTo(map));
  const pts = [[o.pickup_lat, o.pickup_lng], [o.dropoff_lat, o.dropoff_lng]];
  if (state.pos) pts.push([state.pos.lat, state.pos.lng]);
  map.fitBounds(L.latLngBounds(pts), { padding: [50, 50] });
}

async function acceptOffer(id) {
  try {
    const { ride } = await api(`/rides/${id}/accept`, { method: 'POST' });
    state.offers.clear();
    onRideUpdate(ride);
  } catch (e) {
    toast(e.message, 'err');
    state.offers.delete(id); renderIdle();
  }
}

async function declineOffer(id) {
  state.offers.delete(id); renderIdle();
  api(`/rides/${id}/decline`, { method: 'POST' }).catch(() => {});
}

// ---------------- Viaje activo ----------------

function onRideUpdate(ride) {
  if (state.ride && state.ride.id !== ride.id && ride.status !== 'accepted') return;
  // Si el viaje fue reasignado (el conductor lo soltó) o cancelado.
  if (ride.driver_id !== session.user.id || ['cancelled', 'expired'].includes(ride.status)) {
    if (state.ride?.id === ride.id) {
      toast(ride.status === 'cancelled' ? 'El pasajero canceló el viaje.' : 'Viaje liberado.', 'err');
      state.ride = null; renderIdle();
    }
    return;
  }
  state.ride = ride;
  clearInterval(offerTicker);
  if (ride.status === 'completed') return renderCompleted();
  renderActive();
}

function navLinks(lat, lng) {
  return `<a class="btn" target="_blank" rel="noopener" href="https://waze.com/ul?ll=${lat},${lng}&navigate=yes">Waze</a>
          <a class="btn" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving">Google Maps</a>`;
}

function renderActive() {
  const r = state.ride;
  clearRideLayers();
  rideMarkers.push(L.marker([r.pickup_lat, r.pickup_lng], { icon: icons.pickup() }).addTo(map));
  rideMarkers.push(L.marker([r.dropoff_lat, r.dropoff_lng], { icon: icons.dropoff() }).addTo(map));
  const target = r.status === 'in_progress' ? [r.dropoff_lat, r.dropoff_lng] : [r.pickup_lat, r.pickup_lng];
  const pts = [target]; if (state.pos) pts.push([state.pos.lat, state.pos.lng]);
  map.fitBounds(L.latLngBounds(pts), { padding: [70, 70], maxZoom: 16 });

  const step = {
    accepted: { title: 'Ve a recoger al pasajero', action: 'Llegué', path: 'arrive', place: r.pickup_address },
    arrived: { title: `Espera a ${r.rider_name?.split(' ')[0]}`, action: 'Iniciar viaje', path: 'start', place: r.pickup_address },
    in_progress: { title: 'Lleva al pasajero a su destino', action: 'Finalizar viaje', path: 'complete', place: r.dropoff_address },
  }[r.status];

  $('#sheet').innerHTML = `
    <div class="status-line">${esc(step.title)}</div>
    <p class="muted">${esc(step.place || '')}</p>
    <div class="driver-card">
      <div class="avatar">${esc(r.rider_name?.[0] || '?')}</div>
      <div style="flex:1"><b>${esc(r.rider_name)}</b> ${r.rider_rating_avg ? `<small>★ ${r.rider_rating_avg}</small>` : ''}<br>
        <small class="muted">${money(r.fare)} · ${PAY_LABEL[r.payment_method]} · ganas ${money(r.driver_earnings)}</small>
        ${r.notes ? `<br><small>📝 ${esc(r.notes)}</small>` : ''}</div>
    </div>
    <div class="row" style="flex-wrap:wrap">${navLinks(...target)}
      ${r.rider_phone ? `<a class="btn" href="tel:${esc(r.rider_phone)}">📞</a>` : ''}</div>
    <button class="btn primary block lg" id="btn-step" style="margin-top:.9rem">${step.action}</button>
    <div class="row" style="margin-top:.6rem">
      ${r.status !== 'in_progress' ? '<button class="btn ghost" id="btn-release">Cancelar viaje</button>' : ''}
      <a class="btn danger" href="tel:911">🆘 ECU 911</a>
    </div>`;
  $('#btn-step').onclick = async e => {
    e.target.disabled = true;
    try { const { ride } = await api(`/rides/${r.id}/${step.path}`, { method: 'POST' }); onRideUpdate(ride); }
    catch (ex) { toast(ex.message, 'err'); e.target.disabled = false; }
  };
  $('#btn-release') && ($('#btn-release').onclick = () => modal(`
    <h3>¿Cancelar este viaje?</h3><p class="muted">Buscaremos otro conductor para el pasajero. Cancelar con frecuencia afecta tu cuenta.</p>
    <div class="row"><button class="btn ghost" data-close>Volver</button><button class="btn danger" id="confirm">Cancelar viaje</button></div>`, {
    onMount(el, close) {
      el.querySelector('#confirm').onclick = async () => {
        try { await api(`/rides/${r.id}/cancel`, { method: 'POST' }); close(); state.ride = null; renderIdle(); }
        catch (ex) { toast(ex.message, 'err'); }
      };
    },
  }));
}

function renderCompleted() {
  const r = state.ride;
  clearRideLayers();
  $('#sheet').innerHTML = `
    <div class="status-line">✅ Viaje completado</div>
    <dl class="kv">
      <dt>Cobra al pasajero</dt><dd><b style="font-size:1.4rem">${money(r.fare)}</b></dd>
      <dt>Método</dt><dd>${PAY_LABEL[r.payment_method]}</dd>
      <dt>Tu ganancia</dt><dd>${money(r.driver_earnings)}</dd>
      <dt>Comisión Zpid</dt><dd>${money(r.commission)}</dd>
      <dt>CO₂ evitado</dt><dd>🌱 ${r.co2_saved_kg} kg</dd>
    </dl>
    ${r.paid ? '<p class="pill ok" style="margin-top:.6rem">Pago registrado</p>' : '<button class="btn block" id="btn-paid" style="margin-top:.8rem">💵 Marcar como cobrado</button>'}
    ${r.rider_rating ? '' : `
      <h3 style="margin-top:1rem;text-align:center">Califica a ${esc(r.rider_name?.split(' ')[0])}</h3>
      <div class="stars">${[1, 2, 3, 4, 5].map(n => `<button data-n="${n}">★</button>`).join('')}</div>`}
    <button class="btn primary block lg" id="btn-next" style="margin-top:.8rem">Seguir recibiendo viajes</button>`;
  let stars = 0;
  document.querySelectorAll('.stars button').forEach(b => b.onclick = () => {
    stars = Number(b.dataset.n);
    document.querySelectorAll('.stars button').forEach(x => x.classList.toggle('on', Number(x.dataset.n) <= stars));
  });
  $('#btn-paid') && ($('#btn-paid').onclick = async () => {
    try { const { ride } = await api(`/rides/${r.id}/paid`, { method: 'POST' }); state.ride = ride; renderCompleted(); } catch (e) { toast(e.message, 'err'); }
  });
  $('#btn-next').onclick = async () => {
    if (stars && !r.rider_rating) await api(`/rides/${r.id}/rate`, { method: 'POST', body: { stars } }).catch(e => toast(e.message, 'err'));
    if (!r.paid) await api(`/rides/${r.id}/paid`, { method: 'POST' }).catch(() => {});
    state.ride = null;
    refresh();
    renderIdle();
  };
}

function clearRideLayers() {
  rideMarkers.forEach(m => m.remove()); rideMarkers = [];
  routeLine?.remove(); routeLine = null;
}

// ---------------- Menú, ganancias, electrolineras ----------------

async function showChargers() {
  const p = state.pos || { lat: map.getCenter().lat, lng: map.getCenter().lng };
  toast('Buscando electrolineras en OpenStreetMap…');
  try {
    const list = await nearbyChargers(p);
    chargerLayer.clearLayers();
    list.forEach(c => L.marker([c.lat, c.lng], { icon: L.divIcon({ className: '', html: '<div class="car-marker">⚡</div>', iconSize: [24, 24], iconAnchor: [12, 12] }) })
      .bindPopup(`<b>${esc(c.name)}</b><br>${esc(c.tags['socket:type2'] ? 'Tipo 2 ' : '')}${esc(c.tags['socket:ccs'] || c.tags['socket:type2_combo'] ? 'CCS ' : '')}${esc(c.tags.opening_hours || '')}<br>
        <a target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}">Cómo llegar</a>`)
      .addTo(chargerLayer));
    if (list.length) { map.fitBounds(L.latLngBounds(list.map(c => [c.lat, c.lng]).concat([[p.lat, p.lng]])), { padding: [40, 40] }); toast(`${list.length} electrolinera(s) encontrada(s)`); }
    else toast('No hay electrolineras registradas en OpenStreetMap a 8 km. ¡Ayuda a mapearlas!', 'err', 5000);
  } catch (e) { toast(e.message, 'err'); }
}

async function showEarnings() {
  const e = await api('/driver/earnings');
  const max = Math.max(1, ...e.days.map(d => d.earnings));
  modal(`<h3>Tus ganancias</h3>
    <div class="stat-grid">
      <div class="stat"><b>${money(e.today.earnings)}</b><small class="muted">hoy · ${e.today.rides} viajes</small></div>
      <div class="stat"><b>${money(e.week.earnings)}</b><small class="muted">7 días · ${e.week.rides} viajes</small></div>
      <div class="stat"><b>${money(e.month.earnings)}</b><small class="muted">30 días</small></div>
      <div class="stat"><b>${Math.round(e.all.co2)} kg</b><small class="muted">CO₂ evitado total</small></div>
    </div>
    <p class="muted" style="margin-top:.8rem">Efectivo cobrado (30 días): ${money(e.month.cash_collected)} · Comisión Zpid (30 días): ${money(e.month.commission)}</p>
    ${e.days.length ? `<div style="display:flex;align-items:flex-end;gap:4px;height:110px;margin:.6rem 0">${e.days.map(d => `
      <div title="${d.day}: ${money(d.earnings)}" style="flex:1;background:var(--accent);border-radius:4px 4px 0 0;height:${Math.max(4, d.earnings / max * 100)}%"></div>`).join('')}</div>
      <small class="muted">Últimos 14 días</small>` : ''}
    <button class="btn block" data-close style="margin-top:1rem">Cerrar</button>`);
}

async function showMenu() {
  const [me, { rides }] = await Promise.all([api('/auth/me'), api('/rides')]);
  const d = me.driver;
  modal(`<h3>${esc(me.user.name)}</h3>
    <p class="muted">${esc(d.vehicle_make)} ${esc(d.vehicle_model)} · <span class="plate">${esc(d.plate)}</span> · ${esc(d.category)}</p>
    <div class="stat-grid">
      <div class="stat"><b>${me.user.rating_avg ?? '—'}</b><small class="muted">calificación (${me.user.rating_count})</small></div>
      <div class="stat"><b>${me.stats.rides}</b><small class="muted">viajes completados</small></div>
    </div>
    <p class="muted" style="margin-top:.8rem">Invita a otros conductores eléctricos con tu código <b class="plate">${esc(me.user.referral_code)}</b></p>
    <h3 style="margin-top:1rem">Últimos viajes</h3>
    <div class="list">${rides.slice(0, 10).map(r => `
      <div class="list-item"><div class="top"><b>${money(r.driver_earnings)}</b><span class="pill ${STATUS_PILL[r.status]}">${STATUS_LABEL[r.status]}</span></div>
      <small class="muted">${fmtDate(r.requested_at)} · ${km(r.distance_km)}</small></div>`).join('') || '<p class="muted">Aún no tienes viajes.</p>'}</div>
    <div class="row" style="margin-top:1rem"><button class="btn ghost" data-close>Cerrar</button><button class="btn danger" id="btn-logout">Cerrar sesión</button></div>`, {
    onMount(el) {
      el.querySelector('#btn-logout').onclick = () => {
        if (state.online) socket.emit('driver:offline', null, () => logout()); else logout();
      };
    },
  });
}


