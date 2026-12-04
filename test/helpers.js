// Arranca un servidor Zpid aislado (SQLite en memoria, sin OSRM) para pruebas.
import http from 'node:http';

process.env.OSRM_URL = '';
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_EMAIL = 'admin@test.ec';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.SEARCH_TIMEOUT_SEC = '180';

const { openDb } = await import('../server/db.js');
const { createApp } = await import('../server/app.js');
const { initRealtime } = await import('../server/realtime.js');
const { io: ioClient } = await import('socket.io-client');

export async function startServer() {
  openDb(':memory:');
  const server = http.createServer(createApp());
  const io = initRealtime(server);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;

  async function api(path, { method = 'GET', body, token } = {}) {
    const res = await fetch(base + '/api' + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ...data };
  }

  function socket(token) {
    const s = ioClient(base, { auth: { token }, transports: ['websocket'], forceNew: true });
    return new Promise((resolve, reject) => { s.on('connect', () => resolve(s)); s.on('connect_error', reject); });
  }

  const close = () => new Promise(r => { io.close(); server.closeAllConnections?.(); server.close(() => r()); });
  return { base, api, socket, close };
}

export const once = (socket, event, filter = () => true, ms = 3000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`timeout esperando ${event}`)), ms);
  const fn = data => { if (filter(data)) { clearTimeout(t); socket.off(event, fn); resolve(data); } };
  socket.on(event, fn);
});

export const emitAck = (socket, event, data) => new Promise(r => socket.emit(event, data, r));

// Puntos reales de Quito.
export const QUITO = {
  carolina: { lat: -0.1830, lng: -78.4840, address: 'Parque La Carolina' },
  centro: { lat: -0.2200, lng: -78.5125, address: 'Centro Histórico' },
  cerca: { lat: -0.1850, lng: -78.4860 },
};
