export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const money = n => `$${Number(n || 0).toFixed(2)}`;
export const km = n => `${Number(n || 0).toFixed(1)} km`;

export function toast(msg, type = 'ok', ms = 3500) {
  let box = document.getElementById('toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const t = document.createElement('div');
  t.className = `toast ${type === 'err' ? 'err' : ''}`;
  t.textContent = msg;
  box.append(t);
  setTimeout(() => t.remove(), ms);
}

export function modal(html, { onMount } = {}) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal card">${html}</div>`;
  const close = () => bg.remove();
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
  document.body.append(bg);
  onMount?.(bg.firstElementChild, close);
  return close;
}

export function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

// Maneja un submit con botón deshabilitado y error visible.
export function onSubmit(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    const err = form.querySelector('.error');
    if (err) err.textContent = '';
    if (btn) btn.disabled = true;
    try { await fn(formData(form), form); }
    catch (ex) { if (err) err.textContent = ex.message; else toast(ex.message, 'err'); }
    finally { if (btn) btn.disabled = false; }
  });
}

export const BOLT_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>';

export const STATUS_LABEL = {
  requested: 'Buscando conductor', accepted: 'Conductor en camino', arrived: 'Tu conductor llegó',
  in_progress: 'En viaje', completed: 'Completado', cancelled: 'Cancelado', expired: 'Sin conductores',
};
export const STATUS_PILL = {
  requested: 'warn', accepted: 'blue', arrived: 'blue', in_progress: 'ok', completed: 'ok', cancelled: 'bad', expired: 'bad',
};

export function fmtDate(s) {
  if (!s) return '';
  const d = new Date(s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('es-EC', { dateStyle: 'medium', timeStyle: 'short' });
}

export const PAY_LABEL = { cash: 'Efectivo', transfer: 'Transferencia' };

// Botón flotante de feedback para testers.
export function feedbackButton(api) {
  const b = document.createElement('button');
  b.className = 'btn sm ghost fab-feedback';
  b.textContent = '💬 Feedback';
  b.onclick = () => modal(`
    <h3>Ayúdanos a mejorar Zpid</h3>
    <p class="muted">Estamos en beta. Cuéntanos un error, idea o problema de seguridad.</p>
    <form>
      <label>Tipo</label>
      <select name="kind"><option value="bug">🐞 Error</option><option value="idea">💡 Idea</option><option value="safety">🛡️ Seguridad</option><option value="other">Otro</option></select>
      <label>Mensaje</label>
      <textarea name="message" rows="4" required minlength="3" maxlength="2000"></textarea>
      <p class="error"></p>
      <div class="row"><button type="button" class="btn ghost" data-close>Cancelar</button><button class="btn primary" type="submit">Enviar</button></div>
    </form>`, {
    onMount(el, close) {
      onSubmit(el.querySelector('form'), async d => {
        await api('/feedback', { method: 'POST', body: { ...d, page: location.pathname } });
        close(); toast('¡Gracias! Lo revisaremos pronto.');
      });
    },
  });
  document.body.append(b);
  return b;
}

export function registerSW() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
