/* global L */
import { api, session, connectSocket, logout } from './api.js';
import { $, esc, money, km, toast, modal, BOLT_SVG, STATUS_LABEL, STATUS_PILL, PAY_LABEL, fmtDate, feedbackButton, registerSW } from './ui.js';
import { createMap, icons, getPosition, searchPlaces, reverseGeocode, debounce, moveMarker, QUITO } from './map.js';
import { renderAuth } from './auth-view.js';

const root = $('#root');
const state = {
  pickup: null, dropoff: null, activeField: 'pickup',
  estimate: null, category: 'eco', payment: 'cash',
  ride: null, rated: new Set(),
};
let map, socket, markers = {}, routeLine, nearbyLayer, nearbyTimer;

registerSW();
start();

async function start() {
  if (!session.token || !session.user) {
    return renderAuth(root, {
      role: 'rider', title: 'Muévete 100% eléctrico', subtitle: 'Viajes en autos eléctricos modernos en Ecuador. Cero emisiones, cero ruido.',
      onDone: () => start(),
    });
  }
  if (session.user.role === 'driver') { location.href = '/conductor'; return; }
  renderShell();
  map = await createMap($('#map'));
  nearbyLayer = L.layerGroup().addTo(map);
  map.on('click', e => setPoint(state.activeField, { lat: e.latlng.lat, lng: e.latlng.lng }));
  feedbackButton(api);

  socket = connectSocket();
  socket.on('ride:update', ride => onRideUpdate(ride));
  socket.on('driver:location', loc => { if (state.ride?.id === loc.ride_id) showDriver(loc); });
  socket.on('connect', refreshActive);

  await refreshActive();
  if (!state.ride) locateMe(true);
}

function renderShell() {
  root.innerHTML = `
    <div class="app">
      <header class="topbar">
        <a class="brand" href="/"><span class="bolt">${BOLT_SVG}</span>Zpid</a>
        <div class="actions">
          <button class="btn sm ghost" id="btn-history">Mis viajes</button>
          <button class="btn sm ghost" id="btn-profile">${esc(session.user.name.split(' ')[0])}</button>
        </div>
      </header>
      <div id="map"></div>
      <section class="sheet" id="sheet"></section>
    </div>`;
  $('#btn-history').onclick = showHistory;
  $('#btn-profile').onclick = showProfile;
}

async function refreshActive() {
  try {
    const { ride } = await api('/rides/active');
    if (ride) onRideUpdate(ride);
    else if (!state.ride || ['requested', 'accepted', 'arrived', 'in_progress'].includes(state.ride.status)) { state.ride = null; renderPlanner(); }
  } catch (e) { toast(e.message, 'err'); }
}

// ---------------- Planificación del viaje ----------------

function renderPlanner() {
  clearRideLayers();
  const s = $('#sheet');
  s.innerHTML = `
    <h3 style="margin-bottom:.7rem">¿A dónde vamos?</h3>
    <div class="place"><span class="dot a"></span><input id="in-pickup" placeholder="Punto de partida" autocomplete="off"><button class="btn sm ghost" id="btn-locate" title="Mi ubicación">◎</button><div class="suggest hidden"></div></div>
    <div class="place"><span class="dot b"></span><input id="in-dropoff" placeholder="Destino" autocomplete="off"><div class="suggest hidden"></div></div>
    <small class="muted">Escribe una dirección o toca el mapa para marcar el punto.</small>
    <div id="estimate"></div>`;
  $('#in-pickup').value = state.pickup?.address || '';
  $('#in-dropoff').value = state.dropoff?.address || '';
  $('#btn-locate').onclick = () => locateMe(false);
  bindSearch($('#in-pickup'), 'pickup');
  bindSearch($('#in-dropoff'), 'dropoff');
  if (!state.pickup) state.activeField = 'pickup';
  else if (!state.dropoff) { state.activeField = 'dropoff'; }
  drawPoints();
  if (state.pickup && state.dropoff) loadEstimate();
  startNearby();
}

function bindSearch(input, field) {
  const box = input.parentElement.querySelector('.suggest');
  input.addEventListener('focus', () => { state.activeField = field; });
  const run = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 3) { box.classList.add('hidden'); return; }
    const near = state.pickup || (map && { lat: map.getCenter().lat, lng: map.getCenter().lng });
    const results = await searchPlaces(q, near).catch(() => []);
    if (!results.length) { box.innerHTML = '<button disabled>Sin resultados. Toca el mapa para marcar el punto.</button>'; box.classList.remove('hidden'); return; }
    box.innerHTML = results.map((r, i) => `<button data-i="${i}">${esc(r.address)}</button>`).join('');
    box.classList.remove('hidden');
    box.querySelectorAll('button[data-i]').forEach(b => b.onclick = () => {
      box.classList.add('hidden');
      setPoint(field, results[Number(b.dataset.i)], { fly: true });
    });
  }, 450);
  input.addEventListener('input', run);
  input.addEventListener('blur', () => setTimeout(() => box.classList.add('hidden'), 200));
}

async function setPoint(field, p, { fly = false } = {}) {
  if (state.ride) return;
  const point = { lat: p.lat, lng: p.lng, address: p.address || 'Buscando dirección…' };
  state[field] = point;
  const input = $(`#in-${field}`);
  if (input) input.value = point.address;
  drawPoints();
  if (fly) map.flyTo([p.lat, p.lng], 15, { duration: .6 });
  if (!p.address) {
    point.address = await reverseGeocode(p);
    if (state[field] === point && input) input.value = point.address;
  }
  if (field === 'pickup' && !state.dropoff) { state.activeField = 'dropoff'; $('#in-dropoff')?.focus({ preventScroll: true }); }
  if (state.pickup && state.dropoff) loadEstimate();
}

function drawPoints() {
  for (const f of ['pickup', 'dropoff']) {
    const p = state[f];
    if (!p) { markers[f]?.remove(); delete markers[f]; continue; }
    if (!markers[f]) {
      markers[f] = L.marker([p.lat, p.lng], { icon: icons[f](), draggable: !state.ride }).addTo(map);
      markers[f].on('dragend', e => { const ll = e.target.getLatLng(); setPoint(f, { lat: ll.lat, lng: ll.lng }); });
    } else markers[f].setLatLng([p.lat, p.lng]);
  }
}

async function loadEstimate() {
  const box = $('#estimate');
  if (!box) return;
  box.innerHTML = '<p class="muted" style="margin-top:1rem">Calculando tarifas…</p>';
  try {
    const est = await api('/rides/estimate', { method: 'POST', body: { pickup: state.pickup, dropoff: state.dropoff } });
    state.estimate = est;
    drawRoute(est.geometry);
    if (!est.options.some(o => o.category === state.category)) state.category = est.options[0]?.category;
    renderOptions();
  } catch (e) {
    box.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

function renderOptions() {
  const est = state.estimate;
  const emoji = { eco: '🚗', confort: '🚙', premium: '✨', xl: '🚐' };
  $('#estimate').innerHTML = `
    <p class="muted" style="margin:.8rem 0 .2rem">${km(est.distance_km)} · ~${est.duration_min} min · 🌱 evitas ${est.co2_saved_kg} kg de CO₂</p>
    <div class="options">${est.options.map(o => `
      <div class="option ${o.category === state.category ? 'selected' : ''}" data-cat="${o.category}">
        <span class="car">${emoji[o.category] || '🚗'}</span>
        <span class="info"><b>${esc(o.name)} · ${o.seats} 👤</b><small class="muted">${esc(o.description)}</small></span>
        <span class="price">${money(o.fare)}</span>
      </div>`).join('')}</div>
    <div class="row">
      <div><label>Pago</label><select id="sel-pay"><option value="cash">💵 Efectivo</option><option value="transfer">🏦 Transferencia</option></select></div>
    </div>
    <label>Nota para el conductor (opcional)</label>
    <input id="in-notes" maxlength="200" placeholder="Ej. portón negro, edificio azul">
    <button class="btn primary block lg" id="btn-request" style="margin-top:.9rem">Pedir ${esc(est.options.find(o => o.category === state.category)?.name || '')}</button>`;
  $('#sel-pay').value = state.payment;
  $('#sel-pay').onchange = e => { state.payment = e.target.value; };
  document.querySelectorAll('.option').forEach(el => el.onclick = () => { state.category = el.dataset.cat; renderOptions(); });
  $('#btn-request').onclick = requestRide;
}

async function requestRide() {
  const btn = $('#btn-request');
  btn.disabled = true;
  try {
    const { ride, drivers_notified } = await api('/rides', { method: 'POST', body: {
      pickup: state.pickup, dropoff: state.dropoff, category: state.category, payment_method: state.payment,
      notes: $('#in-notes').value || undefined } });
    if (!drivers_notified) toast('Aún no hay conductores cerca, seguimos buscando…');
    onRideUpdate(ride);
  } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
}

// ---------------- Viaje activo ----------------

function onRideUpdate(ride) {
  if (state.ride && ride.id !== state.ride.id && ['completed', 'cancelled', 'expired'].includes(ride.status)) return;
  const prev = state.ride?.status;
  state.ride = ride;
  stopNearby();
  if (ride.status !== prev) notifyStatus(ride);
  if (['requested', 'accepted', 'arrived', 'in_progress'].includes(ride.status)) renderActive();
  else renderFinished();
}

function notifyStatus(ride) {
  const msg = { accepted: `${ride.driver_name?.split(' ')[0]} aceptó tu viaje`, arrived: '¡Tu conductor llegó!', completed: '¡Llegaste a tu destino!' }[ride.status];
  if (msg && document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') new Notification('Zpid', { body: msg });
  if (msg) toast(msg);
  if (navigator.vibrate && ['accepted', 'arrived'].includes(ride.status)) navigator.vibrate([200, 100, 200]);
}

function renderActive() {
  const r = state.ride;
  state.pickup = { lat: r.pickup_lat, lng: r.pickup_lng, address: r.pickup_address };
  state.dropoff = { lat: r.dropoff_lat, lng: r.dropoff_lng, address: r.dropoff_address };
  drawPoints();
  Object.values(markers).forEach(m => m.dragging?.disable());
  if (!routeLine) map.fitBounds(L.latLngBounds([[r.pickup_lat, r.pickup_lng], [r.dropoff_lat, r.dropoff_lng]]), { padding: [60, 60] });
  if (r.driver_location) showDriver(r.driver_location);

  const s = $('#sheet');
  const searching = r.status === 'requested';
  const sub = {
    requested: 'Estamos avisando a los conductores eléctricos cercanos.',
    accepted: 'Tu conductor va hacia el punto de partida.',
    arrived: 'Tu conductor te espera en el punto de partida.',
    in_progress: `Rumbo a ${esc(r.dropoff_address || 'tu destino')}.`,
  }[r.status];
  s.innerHTML = `
    <div class="status-line">${searching || r.status === 'in_progress' ? '<span class="pulse"></span>' : ''}${STATUS_LABEL[r.status]}</div>
    <p class="muted">${sub}</p>
    ${r.driver_id ? `
      <div class="driver-card">
        <div class="avatar">${esc(r.driver_name?.[0] || '?')}</div>
        <div style="flex:1">
          <b>${esc(r.driver_name)}</b> ${r.driver_rating_avg ? `<small>★ ${r.driver_rating_avg}</small>` : '<small class="pill blue">Nuevo</small>'}<br>
          <small>${esc(r.vehicle_make)} ${esc(r.vehicle_model)} · ${esc(r.color || '')}</small><br>
          <span class="plate">${esc(r.plate)}</span>
          ${r.driver_location?.battery != null ? `<small class="muted"> 🔋 ${r.driver_location.battery}%</small>` : ''}
        </div>
      </div>` : ''}
    <dl class="kv">
      <dt>Tarifa</dt><dd><b>${money(r.fare)}</b> · ${PAY_LABEL[r.payment_method]}</dd>
      <dt>Origen</dt><dd>${esc(r.pickup_address || '')}</dd>
      <dt>Destino</dt><dd>${esc(r.dropoff_address || '')}</dd>
    </dl>
    <div class="row" style="margin-top:1rem; flex-wrap:wrap">
      ${r.driver_phone ? `<a class="btn" href="tel:${esc(r.driver_phone)}">📞 Llamar</a><a class="btn" href="https://wa.me/${waNumber(r.driver_phone)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
      ${r.driver_id ? '<button class="btn" id="btn-share">🔗 Compartir viaje</button>' : ''}
    </div>
    <div class="row" style="margin-top:.6rem">
      ${r.status !== 'in_progress' ? '<button class="btn ghost" id="btn-cancel">Cancelar viaje</button>' : ''}
      ${r.driver_id ? '<a class="btn danger" href="tel:911">🆘 ECU 911</a>' : ''}
    </div>`;
  $('#btn-cancel') && ($('#btn-cancel').onclick = cancelRide);
  $('#btn-share') && ($('#btn-share').onclick = shareRide);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

function waNumber(phone) {
  const d = String(phone).replace(/\D/g, '');
  return d.startsWith('0') ? '593' + d.slice(1) : d;
}

function showDriver(loc) {
  if (!markers.driver) markers.driver = L.marker([loc.lat, loc.lng], { icon: icons.car(loc.heading), zIndexOffset: 1000 }).addTo(map);
  else moveMarker(markers.driver, loc);
  if (state.ride && loc.battery != null) state.ride.driver_location = loc;
}

async function cancelRide() {
  const r = state.ride;
  modal(`<h3>¿Cancelar el viaje?</h3>
    <p class="muted">${r.status === 'requested' ? 'Aún no se asigna conductor.' : 'Tu conductor ya está en camino.'}</p>
    <label>Motivo (opcional)</label><input id="cancel-reason" maxlength="200">
    <div class="row" style="margin-top:1rem"><button class="btn ghost" data-close>Volver</button><button class="btn danger" id="confirm-cancel">Cancelar viaje</button></div>`, {
    onMount(el, close) {
      el.querySelector('#confirm-cancel').onclick = async () => {
        try { const { ride } = await api(`/rides/${r.id}/cancel`, { method: 'POST', body: { reason: el.querySelector('#cancel-reason').value || undefined } }); close(); onRideUpdate(ride); }
        catch (e) { toast(e.message, 'err'); }
      };
    },
  });
}

async function shareRide() {
  const url = `${location.origin}/track/${state.ride.share_token}`;
  const text = `Sigue mi viaje Zpid en tiempo real (${state.ride.vehicle_model}, placa ${state.ride.plate}):`;
  if (navigator.share) { navigator.share({ title: 'Mi viaje Zpid', text, url }).catch(() => {}); return; }
  await navigator.clipboard?.writeText(`${text} ${url}`).catch(() => {});
  toast('Enlace copiado. Compártelo con quien quieras.');
}

function renderFinished() {
  const r = state.ride;
  markers.driver?.remove(); delete markers.driver;
  const s = $('#sheet');
  if (r.status === 'completed') {
    s.innerHTML = `
      <div class="status-line">✅ Llegaste a tu destino</div>
      <p class="muted">Gracias por moverte en eléctrico. Evitaste <b>${r.co2_saved_kg} kg de CO₂</b> 🌱</p>
      <dl class="kv"><dt>Total</dt><dd><b style="font-size:1.3rem">${money(r.fare)}</b></dd><dt>Pago</dt><dd>${PAY_LABEL[r.payment_method]}</dd><dt>Distancia</dt><dd>${km(r.distance_km)}</dd></dl>
      ${r.driver_rating ? '<p style="margin-top:1rem">¡Gracias por calificar!</p>' : `
        <h3 style="margin-top:1.2rem;text-align:center">¿Cómo estuvo tu viaje con ${esc(r.driver_name?.split(' ')[0])}?</h3>
        <div class="stars">${[1, 2, 3, 4, 5].map(n => `<button data-n="${n}">★</button>`).join('')}</div>
        <input id="rate-comment" placeholder="Comentario (opcional)" maxlength="300">`}
      <button class="btn primary block lg" id="btn-done" style="margin-top:1rem">${r.driver_rating ? 'Nuevo viaje' : 'Enviar y terminar'}</button>`;
    let stars = 0;
    s.querySelectorAll('.stars button').forEach(b => b.onclick = () => {
      stars = Number(b.dataset.n);
      s.querySelectorAll('.stars button').forEach(x => x.classList.toggle('on', Number(x.dataset.n) <= stars));
    });
    $('#btn-done').onclick = async () => {
      if (!r.driver_rating && stars) {
        try { await api(`/rides/${r.id}/rate`, { method: 'POST', body: { stars, comment: $('#rate-comment').value || undefined } }); }
        catch (e) { toast(e.message, 'err'); }
      }
      resetTrip();
    };
  } else {
    s.innerHTML = `
      <div class="status-line">${r.status === 'expired' ? '😕 No encontramos conductor' : 'Viaje cancelado'}</div>
      <p class="muted">${r.status === 'expired' ? 'Zpid está creciendo y aún no hay suficientes conductores eléctricos en tu zona. Inténtalo de nuevo en unos minutos.' : (r.cancelled_by === 'rider' ? 'Cancelaste este viaje.' : 'El viaje fue cancelado.')}</p>
      <button class="btn primary block lg" id="btn-retry">${r.status === 'expired' ? 'Intentar de nuevo' : 'Nuevo viaje'}</button>`;
    $('#btn-retry').onclick = () => { const keep = r.status === 'expired'; resetTrip(keep); if (keep) requestAgain(r); };
  }
}

function requestAgain(r) {
  state.pickup = { lat: r.pickup_lat, lng: r.pickup_lng, address: r.pickup_address };
  state.dropoff = { lat: r.dropoff_lat, lng: r.dropoff_lng, address: r.dropoff_address };
  state.category = r.category; state.payment = r.payment_method;
  renderPlanner();
}

function resetTrip(keepPoints = false) {
  state.ride = null; state.estimate = null;
  if (!keepPoints) { state.dropoff = null; }
  clearRideLayers();
  renderPlanner();
}

function clearRideLayers() {
  markers.driver?.remove(); delete markers.driver;
  routeLine?.remove(); routeLine = null;
  if (!state.dropoff) { markers.dropoff?.remove(); delete markers.dropoff; }
}

function drawRoute(geometry) {
  routeLine?.remove();
  routeLine = L.polyline(geometry, { color: '#1fe08f', weight: 5, opacity: .85 }).addTo(map);
  const isDesktop = innerWidth >= 900;
  map.fitBounds(routeLine.getBounds(), { paddingTopLeft: [isDesktop ? 440 : 40, 60], paddingBottomRight: [40, isDesktop ? 60 : innerHeight * .55] });
}

async function locateMe(silent) {
  try {
    const p = await getPosition();
    map.setView([p.lat, p.lng], 16);
    markers.me ? markers.me.setLatLng([p.lat, p.lng]) : (markers.me = L.marker([p.lat, p.lng], { icon: icons.me(), interactive: false }).addTo(map));
    if (!state.ride) setPoint('pickup', p);
  } catch (e) {
    if (!silent) toast(e.message, 'err');
    else map.setView(QUITO, 13);
  }
}

// Autos cercanos para dar sensación de disponibilidad.
function startNearby() {
  stopNearby();
  const load = async () => {
    const c = state.pickup || map.getCenter();
    try {
      const { drivers } = await api(`/rides/nearby-drivers?lat=${c.lat}&lng=${c.lng}`);
      nearbyLayer.clearLayers();
      drivers.forEach(d => L.marker([d.lat, d.lng], { icon: icons.car(), interactive: false, opacity: .85 }).addTo(nearbyLayer));
    } catch { /* silencioso */ }
  };
  load();
  nearbyTimer = setInterval(load, 15000);
}
function stopNearby() { clearInterval(nearbyTimer); nearbyLayer?.clearLayers(); }

// ---------------- Historial y perfil ----------------

async function showHistory() {
  const { rides } = await api('/rides');
  modal(`<h3>Mis viajes</h3>
    <div class="list">${rides.length ? rides.map(r => `
      <div class="list-item">
        <div class="top"><b>${money(r.fare)} · ${esc(r.category_name)}</b><span class="pill ${STATUS_PILL[r.status]}">${STATUS_LABEL[r.status]}</span></div>
        <small class="muted">${fmtDate(r.requested_at)}</small><br>
        <small>${esc(r.pickup_address || '')} → ${esc(r.dropoff_address || '')}</small>
        ${r.driver_name ? `<br><small class="muted">${esc(r.driver_name)} · ${esc(r.plate)}${r.driver_rating ? ` · tu calificación ${'★'.repeat(r.driver_rating)}` : ''}</small>` : ''}
      </div>`).join('') : '<p class="muted">Aún no tienes viajes. ¡Pide el primero!</p>'}</div>
    <button class="btn block" data-close style="margin-top:1rem">Cerrar</button>`);
}

async function showProfile() {
  const me = await api('/auth/me');
  const link = `${location.origin}/app?ref=${me.user.referral_code}`;
  modal(`<h3>${esc(me.user.name)}</h3>
    <p class="muted">${esc(me.user.email)} · ${esc(me.user.phone || '')}</p>
    <div class="stat-grid">
      <div class="stat"><b>${me.stats.rides}</b><small class="muted">viajes</small></div>
      <div class="stat"><b>${Math.round(me.stats.co2)} kg</b><small class="muted">CO₂ evitado</small></div>
      <div class="stat"><b>${Math.round(me.stats.km)} km</b><small class="muted">eléctricos</small></div>
      <div class="stat"><b>${me.user.rating_avg ?? '—'}</b><small class="muted">tu calificación</small></div>
    </div>
    <h3 style="margin-top:1.2rem">Invita a tu gente ⚡</h3>
    <p class="muted">Comparte tu código <b class="plate">${esc(me.user.referral_code)}</b>. Has invitado a ${me.referrals} persona(s).</p>
    <button class="btn block" id="btn-invite">Compartir invitación</button>
    <div class="row" style="margin-top:1rem"><button class="btn ghost" data-close>Cerrar</button><button class="btn danger" id="btn-logout">Cerrar sesión</button></div>`, {
    onMount(el) {
      el.querySelector('#btn-logout').onclick = logout;
      el.querySelector('#btn-invite').onclick = async () => {
        const text = `Únete a Zpid, viajes 100% eléctricos en Ecuador ⚡ Usa mi código ${me.user.referral_code}:`;
        if (navigator.share) navigator.share({ title: 'Zpid', text, url: link }).catch(() => {});
        else { await navigator.clipboard?.writeText(`${text} ${link}`).catch(() => {}); toast('Invitación copiada'); }
      };
    },
  });
}


