// Pantalla de acceso/registro compartida por pasajero y conductor.
import { api, session, getConfig } from './api.js';
import { $, esc, onSubmit, BOLT_SVG } from './ui.js';

export async function renderAuth(root, { role, title, subtitle, registerExtra = '', onRegisterData, onDone }) {
  const cfg = await getConfig();
  const ref = new URLSearchParams(location.search).get('ref') || new URLSearchParams(location.search).get('invite') || '';
  const cityOpts = cfg.cities.map(c => `<option>${esc(c)}</option>`).join('');
  root.innerHTML = `
    <div class="auth-wrap">
      <div class="card">
        <a class="brand" href="/"><span class="bolt">${BOLT_SVG}</span>Zpid</a>
        <h2 style="margin-top:1rem">${esc(title)}</h2>
        <p class="muted">${esc(subtitle)}</p>
        <div class="tabs"><button data-tab="login" class="active">Ingresar</button><button data-tab="register">Crear cuenta</button></div>
        <form id="login-form">
          <label>Correo</label><input name="email" type="email" autocomplete="email" required>
          <label>Contraseña</label><input name="password" type="password" autocomplete="current-password" required>
          <p class="error"></p>
          <button class="btn primary block lg" type="submit">Ingresar</button>
        </form>
        <form id="register-form" class="hidden">
          <label>Nombre completo</label><input name="name" required minlength="2" maxlength="80" autocomplete="name">
          <div class="row">
            <div><label>Celular</label><input name="phone" type="tel" required placeholder="0991234567" autocomplete="tel"></div>
            <div><label>Ciudad</label><select name="city">${cityOpts}</select></div>
          </div>
          <label>Correo</label><input name="email" type="email" required autocomplete="email">
          <label>Contraseña (mín. 8)</label><input name="password" type="password" minlength="8" required autocomplete="new-password">
          ${registerExtra}
          <label>Código de invitación ${cfg.requireInvite ? '(requerido en beta)' : '(opcional)'}</label>
          <input name="invite_code" value="${esc(ref)}" ${cfg.requireInvite ? 'required' : ''} placeholder="ZP-XXXXXX o código de un amigo" style="text-transform:uppercase">
          <label class="check"><input type="checkbox" required> <span>Acepto los <a href="/terminos" target="_blank">términos y la política de privacidad</a> de Zpid.</span></label>
          <p class="error"></p>
          <button class="btn primary block lg" type="submit">Crear cuenta</button>
        </form>
      </div>
    </div>`;

  const tabs = root.querySelectorAll('[data-tab]');
  const show = t => {
    tabs.forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    $('#login-form', root).classList.toggle('hidden', t !== 'login');
    $('#register-form', root).classList.toggle('hidden', t !== 'register');
  };
  tabs.forEach(b => b.onclick = () => show(b.dataset.tab));
  if (ref || location.hash === '#registro') show('register');

  onSubmit($('#login-form', root), async d => {
    const res = await api('/auth/login', { method: 'POST', body: d });
    if (res.user.role !== role && res.user.role !== 'admin') {
      throw new Error(role === 'driver' ? 'Esta cuenta es de pasajero. Usa /app para pedir viajes.' : 'Esta cuenta es de conductor. Usa /conductor.');
    }
    session.save(res); onDone(res.user);
  });
  onSubmit($('#register-form', root), async (d, form) => {
    const body = onRegisterData ? onRegisterData(d, form) : d;
    const res = await api(role === 'driver' ? '/auth/register-driver' : '/auth/register', { method: 'POST', body });
    session.save(res); onDone(res.user);
  });
  return root;
}
