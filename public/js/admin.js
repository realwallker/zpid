/* global L */
import { api, session, connectSocket, logout } from './api.js';
import { $, esc, money, km, toast, modal, onSubmit, BOLT_SVG, STATUS_LABEL, STATUS_PILL, PAY_LABEL, fmtDate } from './ui.js';
import { createMap, icons } from './map.js';

const root = $('#root');
const SECTIONS = {
  dashboard: ['📊 Resumen', renderDashboard],
  live: ['🗺️ En vivo', renderLive],
  drivers: ['🚘 Conductores', renderDrivers],
  rides: ['🧾 Viajes', renderRides],
  users: ['👥 Usuarios', renderUsers],
  community: ['🌱 Comunidad', renderCommunity],
  feedback: ['💬 Feedback', renderFeedback],
  settings: ['⚙️ Tarifas y ajustes', renderSettings],
};
let current = location.hash.slice(1) || 'dashboard';
let liveMap, liveTimer;

if (!session.token || session.user?.role !== 'admin') renderLogin();
else renderShell();

function renderLogin() {
  root.innerHTML = `<div class="auth-wrap"><div class="card">
    <a class="brand"><span class="bolt">${BOLT_SVG}</span>Zpid Admin</a>
    <form style="margin-top:1rem">
      <label>Correo</label><input name="email" type="email" required>
      <label>Contraseña</label><input name="password" type="password" required>
      <p class="error"></p><button class="btn primary block" type="submit">Ingresar</button>
    </form></div></div>`;
  onSubmit($('form'), async d => {
    const res = await api('/auth/login', { method: 'POST', body: d });
    if (res.user.role !== 'admin') throw new Error('Esta cuenta no es de administrador.');
    session.save(res); renderShell();
  });
}

function renderShell() {
  root.innerHTML = `<div class="admin">
    <nav><a class="brand" href="/" style="margin-bottom:1rem"><span class="bolt">${BOLT_SVG}</span>Zpid</a>
      ${Object.entries(SECTIONS).map(([k, [label]]) => `<button data-s="${k}">${label}<span id="badge-${k}"></span></button>`).join('')}
      <button id="btn-logout" style="margin-top:auto">↩ Salir</button></nav>
    <main id="main"></main></div>`;
  root.querySelectorAll('[data-s]').forEach(b => b.onclick = () => go(b.dataset.s));
  $('#btn-logout').onclick = logout;
  const socket = connectSocket();
  socket.on('admin:ride', () => { if (current === 'live') loadLive(); if (current === 'dashboard') renderDashboard(); });
  go(current);
}

function go(s) {
  if (!SECTIONS[s]) s = 'dashboard';
  current = s; location.hash = s;
  clearInterval(liveTimer); liveMap?.remove(); liveMap = null;
  root.querySelectorAll('[data-s]').forEach(b => b.classList.toggle('active', b.dataset.s === s));
  $('#main').innerHTML = '<p class="muted">Cargando…</p>';
  SECTIONS[s][1]().catch(e => { $('#main').innerHTML = `<p class="error">${esc(e.message)}</p>`; });
}

const stat = (v, l) => `<div class="stat"><b>${v}</b><small class="muted">${l}</small></div>`;

async function renderDashboard() {
  const s = await api('/admin/stats');
  const badge = (k, n) => { const el = $(`#badge-${k}`); if (el) el.innerHTML = n ? `<span class="badge">${n}</span>` : ''; };
  badge('drivers', s.drivers.pending); badge('feedback', s.feedback_open);
  const max = Math.max(1, ...s.rides_by_day.map(d => d.requested));
  $('#main').innerHTML = `
    <h2>Resumen</h2>
    <div class="grid4">
      ${stat(s.rides.completed || 0, 'viajes completados')}
      ${stat(s.rides.active || 0, 'viajes activos')}
      ${stat(s.online_drivers, 'conductores en línea')}
      ${stat(money(s.rides.gmv), 'facturación total (GMV)')}
      ${stat(money(s.rides.revenue), 'ingresos Zpid (comisión)')}
      ${stat(`${s.rides.co2} kg`, 'CO₂ evitado')}
      ${stat(s.users.riders || 0, 'pasajeros')}
      ${stat(`${s.drivers.approved || 0} / ${s.users.drivers || 0}`, 'conductores aprobados / registrados')}
      ${stat(s.drivers.pending || 0, 'conductores por aprobar')}
      ${stat(s.users.new_7d || 0, 'registros últimos 7 días')}
      ${stat(`${s.waitlist.riders || 0} / ${s.waitlist.drivers || 0}`, 'lista de espera (pasajeros / conductores)')}
      ${stat(s.rides.total ? Math.round((s.rides.completed / s.rides.total) * 100) + '%' : '—', 'tasa de viajes completados')}
    </div>
    <div class="card"><h3>Viajes últimos 14 días</h3>
      ${s.rides_by_day.length ? `<div style="display:flex;align-items:flex-end;gap:6px;height:160px">${s.rides_by_day.map(d => `
        <div style="flex:1;max-width:48px;display:flex;flex-direction:column;justify-content:flex-end;height:100%" title="${d.day}: ${d.completed}/${d.requested}">
          <div style="background:var(--panel-2);height:${(d.requested - d.completed) / max * 100}%;border-radius:4px 4px 0 0"></div>
          <div style="background:var(--accent);height:${d.completed / max * 100}%"></div>
          <small class="muted" style="font-size:.65rem;text-align:center">${d.day.slice(5)}</small></div>`).join('')}</div>
        <small class="muted">Verde: completados · gris: no completados</small>` : '<p class="muted">Sin viajes todavía.</p>'}
    </div>`;
}

async function renderLive() {
  $('#main').innerHTML = `<h2>En vivo</h2><div class="toolbar"><span id="live-info" class="muted"></span></div><div id="live-map"></div><div id="live-rides" style="margin-top:1rem"></div>`;
  liveMap = await createMap($('#live-map'), { zoom: 12 });
  liveMap.layer = L.layerGroup().addTo(liveMap);
  await loadLive(true);
  liveTimer = setInterval(loadLive, 5000);
}

async function loadLive(fit = false) {
  if (!liveMap) return;
  const { drivers, rides } = await api('/admin/live');
  liveMap.layer.clearLayers();
  const pts = [];
  drivers.forEach(d => { pts.push([d.lat, d.lng]); L.marker([d.lat, d.lng], { icon: icons.car() }).bindPopup(`<b>${esc(d.name)}</b><br>${esc(d.vehicle_model)} · ${esc(d.plate)}<br>🔋 ${d.battery ?? '?'}%`).addTo(liveMap.layer); });
  rides.forEach(r => { pts.push([r.pickup_lat, r.pickup_lng]); L.marker([r.pickup_lat, r.pickup_lng], { icon: icons.pickup() }).bindPopup(`Viaje #${r.id} · ${STATUS_LABEL[r.status]}<br>${esc(r.rider_name)}`).addTo(liveMap.layer); });
  if (fit && pts.length) liveMap.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
  $('#live-info').textContent = `${drivers.length} conductores en línea · ${rides.length} viajes activos · se actualiza cada 5 s`;
  $('#live-rides').innerHTML = rides.length ? ridesTable(rides, true) : '';
  bindRideCancel();
}

function ridesTable(rides, canCancel = false) {
  return `<div class="tbl"><table><thead><tr><th>#</th><th>Fecha</th><th>Estado</th><th>Pasajero</th><th>Conductor</th><th>Ruta</th><th>Tarifa</th><th>Calif.</th>${canCancel ? '<th></th>' : ''}</tr></thead><tbody>
    ${rides.map(r => `<tr>
      <td>${r.id}</td><td>${fmtDate(r.requested_at)}</td>
      <td><span class="pill ${STATUS_PILL[r.status]}">${STATUS_LABEL[r.status]}</span>${r.cancel_reason ? `<br><small class="muted">${esc(r.cancelled_by)}: ${esc(r.cancel_reason)}</small>` : ''}</td>
      <td>${esc(r.rider_name)}<br><small class="muted">${esc(r.rider_phone || '')}</small></td>
      <td>${r.driver_name ? `${esc(r.driver_name)}<br><small class="muted">${esc(r.plate)}</small>` : '—'}</td>
      <td><small>${esc(r.pickup_address || '')}<br>→ ${esc(r.dropoff_address || '')}</small><br><small class="muted">${km(r.distance_km)} · ${esc(r.category_name)}</small></td>
      <td>${money(r.fare)}<br><small class="muted">${PAY_LABEL[r.payment_method]}${r.paid ? ' ✓' : ''}</small></td>
      <td>${r.driver_rating ? '★' + r.driver_rating : ''}${r.driver_comment ? `<br><small>${esc(r.driver_comment)}</small>` : ''}</td>
      ${canCancel ? `<td>${['requested', 'accepted', 'arrived', 'in_progress'].includes(r.status) ? `<button class="btn sm danger" data-cancel-ride="${r.id}">Cancelar</button>` : ''}</td>` : ''}
    </tr>`).join('')}</tbody></table></div>`;
}

function bindRideCancel() {
  document.querySelectorAll('[data-cancel-ride]').forEach(b => b.onclick = async () => {
    const reason = prompt('Motivo de la cancelación');
    if (reason === null) return;
    try { await api(`/admin/rides/${b.dataset.cancelRide}/cancel`, { method: 'POST', body: { reason } }); toast('Viaje cancelado'); go(current); }
    catch (e) { toast(e.message, 'err'); }
  });
}

async function renderRides() {
  const status = sessionStorage.getItem('rides_status') || '';
  const { rides } = await api(`/admin/rides${status ? `?status=${status}` : ''}`);
  $('#main').innerHTML = `<h2>Viajes</h2>
    <div class="toolbar"><select id="f-status"><option value="">Todos</option>${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
    <button class="btn sm" id="btn-csv">Exportar CSV</button></div>
    ${rides.length ? ridesTable(rides, true) : '<p class="muted">Sin viajes.</p>'}`;
  $('#f-status').value = status;
  $('#f-status').onchange = e => { sessionStorage.setItem('rides_status', e.target.value); renderRides(); };
  $('#btn-csv').onclick = () => downloadCsv('viajes.csv', rides, ['id', 'requested_at', 'status', 'category', 'rider_name', 'driver_name', 'plate', 'pickup_address', 'dropoff_address', 'distance_km', 'fare', 'commission', 'driver_earnings', 'payment_method', 'paid', 'driver_rating', 'co2_saved_kg']);
  bindRideCancel();
}

async function renderDrivers() {
  const status = sessionStorage.getItem('drivers_status') ?? 'pending';
  const [{ drivers }, cfg] = await Promise.all([api(`/admin/drivers${status ? `?status=${status}` : ''}`), api('/config')]);
  $('#main').innerHTML = `<h2>Conductores</h2>
    <div class="toolbar"><select id="f-status"><option value="">Todos</option><option value="pending">Por aprobar</option><option value="approved">Aprobados</option><option value="rejected">Rechazados</option><option value="suspended">Suspendidos</option></select></div>
    <p class="muted">Antes de aprobar: verifica cédula, licencia vigente, matrícula del vehículo y que sea 100% eléctrico (idealmente en persona o videollamada).</p>
    ${drivers.length ? `<div class="tbl"><table><thead><tr><th>Conductor</th><th>Vehículo</th><th>Documentos</th><th>Estado</th><th>Viajes</th><th>Acciones</th></tr></thead><tbody>
    ${drivers.map(d => `<tr>
      <td><b>${esc(d.name)}</b>${d.online ? ' <span class="pill ok">en línea</span>' : ''}<br><small>${esc(d.email)}<br>${esc(d.phone || '')} · ${esc(d.city || '')}</small><br><small class="muted">Registro: ${fmtDate(d.created_at)}</small></td>
      <td>${esc(d.vehicle_make)} ${esc(d.vehicle_model)} ${d.vehicle_year}<br><span class="plate">${esc(d.plate)}</span> ${esc(d.color || '')}<br>
        <select data-cat="${d.user_id}" style="margin-top:.3rem;padding:.3rem">${cfg.categories.map(c => `<option value="${c.id}" ${c.id === d.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></td>
      <td><small>Cédula: ${esc(d.cedula || '—')}<br>Licencia: ${esc(d.license_number || '—')}<br>Autonomía: ${d.range_km || '?'} km</small></td>
      <td><span class="pill ${{ approved: 'ok', pending: 'warn', rejected: 'bad', suspended: 'bad' }[d.status]}">${d.status}</span>${d.admin_notes ? `<br><small class="muted">${esc(d.admin_notes)}</small>` : ''}</td>
      <td>${d.completed_rides}${d.rating_avg ? `<br>★ ${d.rating_avg}` : ''}</td>
      <td style="white-space:nowrap">
        ${d.status !== 'approved' ? `<button class="btn sm primary" data-st="approved" data-id="${d.user_id}">Aprobar</button>` : ''}
        ${d.status === 'pending' ? `<button class="btn sm" data-st="rejected" data-id="${d.user_id}">Rechazar</button>` : ''}
        ${d.status === 'approved' ? `<button class="btn sm danger" data-st="suspended" data-id="${d.user_id}">Suspender</button>` : ''}
        ${d.phone ? `<a class="btn sm ghost" target="_blank" rel="noopener" href="https://wa.me/${String(d.phone).replace(/\D/g, '').replace(/^0/, '593')}">WhatsApp</a>` : ''}
      </td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No hay conductores en este estado.</p>'}`;
  $('#f-status').value = status;
  $('#f-status').onchange = e => { sessionStorage.setItem('drivers_status', e.target.value); renderDrivers(); };
  document.querySelectorAll('[data-st]').forEach(b => b.onclick = async () => {
    const st = b.dataset.st;
    const notes = st === 'approved' ? null : prompt('Nota para el conductor (motivo)');
    if (notes === null && st !== 'approved') return;
    const cat = document.querySelector(`[data-cat="${b.dataset.id}"]`).value;
    try { await api(`/admin/drivers/${b.dataset.id}/status`, { method: 'POST', body: { status: st, notes, category: cat } }); toast('Actualizado'); renderDrivers(); }
    catch (e) { toast(e.message, 'err'); }
  });
  document.querySelectorAll('[data-cat]').forEach(s => s.onchange = async () => {
    const d = drivers.find(x => String(x.user_id) === s.dataset.cat);
    await api(`/admin/drivers/${d.user_id}/status`, { method: 'POST', body: { status: d.status, category: s.value } });
    toast('Categoría actualizada');
  });
}

async function renderUsers() {
  const q = sessionStorage.getItem('users_q') || '';
  const { users } = await api(`/admin/users?q=${encodeURIComponent(q)}`);
  $('#main').innerHTML = `<h2>Usuarios</h2>
    <form class="toolbar" id="f-search"><input name="q" placeholder="Buscar nombre, correo o teléfono" value="${esc(q)}"><button class="btn sm">Buscar</button>
    <button type="button" class="btn sm" id="btn-csv">Exportar CSV</button></form>
    <div class="tbl"><table><thead><tr><th>#</th><th>Nombre</th><th>Contacto</th><th>Rol</th><th>Viajes</th><th>Referidos</th><th>Calif.</th><th>Registro</th><th></th></tr></thead><tbody>
    ${users.map(u => `<tr><td>${u.id}</td><td>${esc(u.name)}</td><td><small>${esc(u.email)}<br>${esc(u.phone || '')}</small></td>
      <td>${u.role}</td><td>${u.rides}</td><td>${u.referrals} <small class="muted">${esc(u.referral_code || '')}</small></td><td>${u.rating_avg ?? '—'}</td>
      <td><small>${fmtDate(u.created_at)}</small></td>
      <td>${u.role !== 'admin' ? `<button class="btn sm ${u.status === 'active' ? 'danger' : ''}" data-u="${u.id}" data-to="${u.status === 'active' ? 'blocked' : 'active'}">${u.status === 'active' ? 'Bloquear' : 'Desbloquear'}</button>` : ''}</td></tr>`).join('')}
    </tbody></table></div>`;
  $('#f-search').onsubmit = e => { e.preventDefault(); sessionStorage.setItem('users_q', e.target.q.value); renderUsers(); };
  $('#btn-csv').onclick = () => downloadCsv('usuarios.csv', users, ['id', 'name', 'email', 'phone', 'city', 'role', 'status', 'rides', 'referrals', 'rating_avg', 'created_at']);
  document.querySelectorAll('[data-u]').forEach(b => b.onclick = async () => {
    if (!confirm('¿Seguro?')) return;
    await api(`/admin/users/${b.dataset.u}/status`, { method: 'POST', body: { status: b.dataset.to } }); renderUsers();
  });
}

async function renderCommunity() {
  const [{ waitlist }, { invites }, { settings }] = await Promise.all([api('/admin/waitlist'), api('/admin/invites'), api('/admin/settings')]);
  $('#main').innerHTML = `<h2>Comunidad</h2>
    <div class="card" style="margin-bottom:1rem">
      <h3>Beta privada</h3>
      <label class="check"><input type="checkbox" id="chk-invite" ${settings.require_invite === '1' ? 'checked' : ''}> <span>Exigir código de invitación para registrarse (los códigos de referido de usuarios también sirven)</span></label>
      <form class="toolbar" id="f-codes"><input name="count" type="number" min="1" max="100" value="10" style="width:90px"> códigos de
        <input name="max_uses" type="number" min="1" max="1000" value="1" style="width:90px"> uso(s)
        <input name="note" placeholder="Nota (ej. evento USFQ)"><button class="btn sm primary">Generar</button></form>
      <div id="new-codes"></div>
    </div>
    <h3>Lista de espera (${waitlist.length})</h3>
    <div class="toolbar"><button class="btn sm" id="btn-csv">Exportar CSV</button></div>
    <div class="tbl" style="margin-bottom:1.2rem"><table><thead><tr><th>Tipo</th><th>Nombre</th><th>Contacto</th><th>Ciudad</th><th>Vehículo</th><th>Fecha</th><th></th></tr></thead><tbody>
      ${waitlist.map(w => `<tr><td>${w.kind === 'driver' ? '🚘 Conductor' : '🙋 Pasajero'}</td><td>${esc(w.name)}</td><td><small>${esc(w.email)}<br>${esc(w.phone || '')}</small></td>
        <td>${esc(w.city || '')}</td><td>${esc(w.vehicle || '')}</td><td><small>${fmtDate(w.created_at)}</small></td>
        <td>${w.invited ? '<span class="pill ok">invitado</span>' : `<button class="btn sm primary" data-inv="${w.id}">Invitar</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Vacía</td></tr>'}
    </tbody></table></div>
    <h3>Códigos de invitación</h3>
    <div class="tbl"><table><thead><tr><th>Código</th><th>Usos</th><th>Nota</th><th>Creado</th></tr></thead><tbody>
      ${invites.map(i => `<tr><td><b>${esc(i.code)}</b></td><td>${i.uses}/${i.max_uses}</td><td>${esc(i.note || '')}</td><td><small>${fmtDate(i.created_at)}</small></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Sin códigos</td></tr>'}
    </tbody></table></div>`;
  $('#chk-invite').onchange = async e => { await api('/admin/settings', { method: 'PUT', body: { require_invite: e.target.checked } }); toast('Guardado'); };
  $('#btn-csv').onclick = () => downloadCsv('lista-espera.csv', waitlist, ['kind', 'name', 'email', 'phone', 'city', 'vehicle', 'invited', 'created_at']);
  onSubmit($('#f-codes'), async d => {
    const { codes } = await api('/admin/invites', { method: 'POST', body: d });
    $('#new-codes').innerHTML = `<p>Nuevos códigos:</p><textarea rows="4" readonly>${codes.join('\n')}</textarea>`;
    toast(`${codes.length} códigos generados`);
  });
  document.querySelectorAll('[data-inv]').forEach(b => b.onclick = async () => {
    const { code, entry } = await api(`/admin/waitlist/${b.dataset.inv}/invite`, { method: 'POST' });
    const page = entry.kind === 'driver' ? 'conductor' : 'app';
    const link = `${location.origin}/${page}?invite=${code}#registro`;
    const msg = `¡Hola ${entry.name.split(' ')[0]}! Ya puedes unirte a Zpid ⚡ Tu código de invitación es ${code}. Regístrate aquí: ${link}`;
    modal(`<h3>Invitación para ${esc(entry.name)}</h3><p>Código: <b class="plate">${esc(code)}</b></p><textarea rows="4" readonly>${esc(msg)}</textarea>
      <div class="row" style="margin-top:.8rem">${entry.phone ? `<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/${String(entry.phone).replace(/\D/g, '').replace(/^0/, '593')}?text=${encodeURIComponent(msg)}">Enviar por WhatsApp</a>` : ''}
      <a class="btn" href="mailto:${esc(entry.email)}?subject=${encodeURIComponent('Tu invitación a Zpid ⚡')}&body=${encodeURIComponent(msg)}">Enviar por correo</a><button class="btn ghost" data-close>Cerrar</button></div>`);
    b.outerHTML = '<span class="pill ok">invitado</span>';
  });
}

async function renderFeedback() {
  const { feedback } = await api('/admin/feedback');
  const kindLabel = { bug: '🐞 Error', idea: '💡 Idea', safety: '🛡️ Seguridad', other: 'Otro' };
  $('#main').innerHTML = `<h2>Feedback de testers</h2>
    <div class="list">${feedback.map(f => `<div class="list-item" style="${f.status === 'done' ? 'opacity:.55' : ''}">
      <div class="top"><b>${kindLabel[f.kind]}</b><small class="muted">${fmtDate(f.created_at)}</small></div>
      <p style="white-space:pre-wrap;margin:.3rem 0">${esc(f.message)}</p>
      <small class="muted">${f.user_name ? `${esc(f.user_name)} (${esc(f.user_role)}) · ${esc(f.user_email)}` : 'Anónimo'} · ${esc(f.page || '')} · ${esc((f.user_agent || '').slice(0, 60))}</small>
      <div style="margin-top:.4rem"><button class="btn sm" data-fb="${f.id}" data-to="${f.status === 'open' ? 'done' : 'open'}">${f.status === 'open' ? '✓ Marcar resuelto' : 'Reabrir'}</button></div>
    </div>`).join('') || '<p class="muted">Sin feedback todavía.</p>'}</div>`;
  document.querySelectorAll('[data-fb]').forEach(b => b.onclick = async () => {
    await api(`/admin/feedback/${b.dataset.fb}/status`, { method: 'POST', body: { status: b.dataset.to } }); renderFeedback();
  });
}

async function renderSettings() {
  const { settings, categories } = await api('/admin/settings');
  $('#main').innerHTML = `<h2>Tarifas y ajustes</h2>
    <form class="card" id="f-settings" style="margin-bottom:1rem;max-width:560px">
      <h3>General</h3>
      <div class="row">
        <div><label>Comisión Zpid (%)</label><input name="commission_rate" type="number" step="0.5" min="0" max="50" value="${Number(settings.commission_rate) * 100}"></div>
        <div><label>Radio de búsqueda (km)</label><input name="search_radius_km" type="number" min="1" max="50" value="${settings.search_radius_km}"></div>
      </div>
      <label>Ciudades (separadas por coma)</label><input name="cities" value="${esc(settings.cities)}">
      <p class="error"></p><button class="btn primary" type="submit">Guardar</button>
    </form>
    <h3>Tarifas por categoría (USD)</h3>
    <p class="muted">Tarifa = base + km × precio/km + minutos × precio/min, con mínimo. Se redondea a 5 centavos.</p>
    <div class="tbl"><table><thead><tr><th>Categoría</th><th>Base</th><th>Por km</th><th>Por min</th><th>Mínima</th><th>Activa</th><th>Ej. 8 km / 20 min</th><th></th></tr></thead><tbody>
      ${categories.map(c => `<tr data-row="${c.id}"><td><b>${esc(c.name)}</b><br><small class="muted">${esc(c.description)}</small></td>
        ${['base_fare', 'per_km', 'per_min', 'minimum_fare'].map(f => `<td><input name="${f}" type="number" step="0.01" min="0" value="${c[f]}" style="width:85px;padding:.4rem"></td>`).join('')}
        <td><input type="checkbox" name="active" ${c.active ? 'checked' : ''} style="width:auto"></td>
        <td>${money(Math.max(c.minimum_fare, c.base_fare + c.per_km * 8 + c.per_min * 20))}</td>
        <td><button class="btn sm primary" data-save="${c.id}">Guardar</button></td></tr>`).join('')}
    </tbody></table></div>`;
  onSubmit($('#f-settings'), async d => {
    await api('/admin/settings', { method: 'PUT', body: { ...d, commission_rate: Number(d.commission_rate) / 100 } });
    toast('Ajustes guardados');
  });
  document.querySelectorAll('[data-save]').forEach(b => b.onclick = async () => {
    const row = document.querySelector(`[data-row="${b.dataset.save}"]`);
    const body = Object.fromEntries(['base_fare', 'per_km', 'per_min', 'minimum_fare'].map(f => [f, Number(row.querySelector(`[name=${f}]`).value)]));
    body.active = row.querySelector('[name=active]').checked;
    try { await api(`/admin/categories/${b.dataset.save}`, { method: 'PUT', body }); toast('Tarifa guardada'); renderSettings(); }
    catch (e) { toast(e.message, 'err'); }
  });
}

function downloadCsv(name, rows, cols) {
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = name; a.click();
}
