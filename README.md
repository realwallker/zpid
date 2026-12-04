# ⚡ Zpid — Viajes 100% eléctricos en Ecuador

Plataforma de transporte tipo "ride-hailing" exclusiva para autos **100% eléctricos** modernos.
Incluye todo lo necesario para empezar a probar en la calle con una comunidad pequeña e ir creciendo:

| Parte | URL | Qué hace |
|---|---|---|
| **Landing + lista de espera** | `/` | Presenta Zpid, muestra tarifas y contadores (comunidad, viajes, CO₂ evitado) y recoge interesados (pasajeros y conductores). |
| **App del pasajero** (PWA) | `/app` | Registro, origen/destino en el mapa o por búsqueda, precio cerrado por categoría, seguimiento del auto en vivo, compartir viaje, botón ECU 911, calificación, historial, código de referido. |
| **App del conductor** (PWA) | `/conductor` | Registro con vehículo eléctrico (catálogo de modelos), aprobación manual, conectarse/desconectarse, ofertas con temporizador, navegación con Waze/Google Maps, flujo llegué → iniciar → finalizar, cobro, ganancias, nivel de batería y electrolineras cercanas (OpenStreetMap). |
| **Panel de administración** | `/admin` | Métricas, mapa en vivo, aprobación de conductores, viajes, usuarios, lista de espera e invitaciones, feedback de testers, tarifas y comisión. Exporta CSV. |
| **Seguimiento público** | `/track/:token` | Enlace que el pasajero comparte con familia/amigos (sin teléfonos ni datos sensibles). |

Las apps son **PWA**: se instalan desde el navegador del celular ("Agregar a pantalla de inicio") sin pasar por App Store / Play Store, ideal para la beta.

## Arrancar en tu computadora

Requisitos: **Node.js 22.13 o superior** (usa la base de datos SQLite integrada en Node; no hay que instalar nada más).

```bash
npm install
```

```bash
npm start
```

Abre http://localhost:3000. El administrador inicial es `admin@zpid.ec` / `zpid-admin-2026` (cámbialo con `ADMIN_EMAIL` y `ADMIN_PASSWORD` antes del primer arranque en producción).

### Probar sin conductores reales: el simulador

En otra terminal, con el servidor corriendo:

```bash
npm run simulate
```

Crea 5 conductores de prueba (aprobados automáticamente) que circulan por Quito, aceptan los viajes que pidas en `/app`, van a recogerte, te llevan y completan el viaje. Variables útiles: `SIM_DRIVERS=10`, `SIM_SPEED_KMH=200` (más rápido), `SIM_LAT`/`SIM_LNG` (otra ciudad, ej. Guayaquil `-2.170998` / `-79.922359`).

> Desde una computadora sin GPS, la app de conductor entra en **modo manual**: toca el mapa para fijar tu ubicación.

### Pruebas automáticas

```bash
npm test
```

Cubren el flujo completo: registro, aprobación de conductor, solo eléctricos, despacho por categoría, aceptación atómica (un solo conductor gana), estados del viaje, cancelaciones, calificaciones, ganancias, beta con invitaciones, referidos, lista de espera, feedback y bloqueo por intentos fallidos de login.

## Cómo funciona

- **Backend:** Node.js + Express + Socket.IO (tiempo real) + SQLite (`node:sqlite`). Código en `server/`.
- **Frontend:** HTML + JavaScript sin framework ni paso de compilación, mapas con Leaflet + OpenStreetMap. Código en `public/`.
- **Despacho:** al pedir un viaje se notifica a los conductores conectados más cercanos (radio configurable, 8 km por defecto) que pueden atender esa categoría. El primero que acepta se queda el viaje. Si nadie acepta en 3 minutos el viaje expira. Si un conductor cancela, se vuelve a buscar otro.
- **Categorías:** Eco, Confort, Premium y XL (6+ plazas). Un auto de categoría superior puede atender viajes de categorías inferiores.
- **Tarifa:** `base + km × precio/km + min × precio/min`, con mínimo, redondeada a 5 centavos (cómodo para efectivo). Se calcula en el servidor con la ruta de OSRM; si OSRM no responde, usa una estimación en línea recta × 1,35.
- **Comisión:** 15 % por defecto (configurable en el panel).
- **Pagos:** efectivo o transferencia directa al conductor (ver plan para pagos con tarjeta).
- **Beta privada:** desde el panel puedes exigir código de invitación. Los códigos de referido de cada usuario también funcionan como invitación, así la comunidad crece de boca en boca.

## Poner en internet

Cualquier hosting que ejecute Node 22 o Docker y tenga **disco persistente** para el archivo SQLite sirve (Railway, Render, Fly.io, un VPS…). Con Docker:

```bash
docker build -t zpid .
```

```bash
docker run -d -p 3000:3000 -v zpid-data:/data -e JWT_SECRET=pon-aqui-un-secreto-largo -e ADMIN_PASSWORD=una-clave-segura zpid
```

Checklist mínimo para producción (ver `.env.example`):

1. `JWT_SECRET` largo y aleatorio, y `ADMIN_PASSWORD` propia.
2. **HTTPS** (obligatorio para que el GPS funcione en celulares). La mayoría de hostings lo dan automático.
3. Volumen persistente para `DB_PATH` y copias de seguridad del archivo `.db`.
4. Proveedor de teselas de mapa (`TILE_URL`) y de rutas (`OSRM_URL`) acordes al tráfico: los servidores públicos de OpenStreetmap/OSRM son solo para uso ligero.
5. Una sola instancia del servidor (el estado de conductores en línea vive en memoria; para escalar a varias instancias ver el plan).

## Estructura

```
server/
  index.js          arranque HTTP + Socket.IO
  app.js            Express, rutas y manejo de errores
  db.js             esquema SQLite, ajustes y datos iniciales
  realtime.js       conductores en línea, despacho, eventos en vivo, expiración
  routes/           auth, rides (pasajero y conductor), driver, admin, public
  pricing.js        tarifas y CO₂
  ev-catalog.js     categorías y modelos eléctricos aceptados
  geo.js            distancias y rutas (OSRM)
public/             landing, /app, /conductor, /admin, /track, PWA
scripts/simulate.js simulador de conductores
test/               pruebas de la API
docs/               plan de lanzamiento
```

Siguiente paso recomendado: lee [`docs/PLAN-LANZAMIENTO.md`](docs/PLAN-LANZAMIENTO.md).
