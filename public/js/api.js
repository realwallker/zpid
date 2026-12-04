// Cliente API + sesión + socket.
const TOKEN_KEY = 'zpid_token';
const USER_KEY = 'zpid_user';

export const session = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  get user() { try { return JSON.parse(localStorage.getItem(USER_KEY)); } catch { return null; } },
  save({ token, user }) { if (token) localStorage.setItem(TOKEN_KEY, token); if (user) localStorage.setItem(USER_KEY, JSON.stringify(user)); },
  clear() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); },
};

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (session.token) headers.authorization = `Bearer ${session.token}`;
  let res;
  try {
    res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error('Sin conexión. Revisa tu internet.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && session.token) { session.clear(); location.reload(); }
  if (!res.ok) throw Object.assign(new Error(data.error || `Error ${res.status}`), { status: res.status });
  return data;
}

let cfgPromise;
export const getConfig = () => (cfgPromise ||= api('/config'));

export function connectSocket(auth = { token: session.token }) {
  // eslint-disable-next-line no-undef
  return io({ auth, transports: ['websocket', 'polling'] });
}

export function logout() { session.clear(); location.reload(); }
