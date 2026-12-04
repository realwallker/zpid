import http from 'node:http';
import { config } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { initRealtime } from './realtime.js';

openDb();
const app = createApp();
const server = http.createServer(app);
initRealtime(server);

server.listen(config.port, () => {
  console.log(`[zpid] ⚡ Servidor en http://localhost:${config.port}`);
  console.log(`[zpid]    Pasajero: /app   Conductor: /conductor   Admin: /admin`);
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
