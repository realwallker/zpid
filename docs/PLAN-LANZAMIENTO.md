# Plan de lanzamiento de Zpid

La app ya permite operar una beta real. Este documento propone cómo pasar de cero a una comunidad
activa de pasajeros y conductores, y qué construir en cada etapa. Las fechas son orientativas.

## Fase 0 — Preparación (semanas 1-2)

**Objetivo:** tener la app en internet y probarla internamente.

- [ ] Desplegar en un hosting con HTTPS y disco persistente (ver README). Comprar dominio (ej. `zpid.ec` vía NIC.ec).
- [ ] Cambiar `ADMIN_PASSWORD` y `JWT_SECRET`. Activar **beta privada** (Panel → Comunidad).
- [ ] Probar con el simulador y luego entre fundadores con 1-2 autos propios en Quito.
- [ ] **Legal (antes de cobrar viajes reales):** revisar con un abogado ecuatoriano la normativa de transporte
      comercial (ANT, ordenanzas municipales de Quito/Guayaquil/Cuenca) y el régimen de las plataformas digitales,
      la Ley Orgánica de Protección de Datos Personales (LOPDP), y la forma societaria y tributaria (SRI, facturación).
      Reemplazar el borrador de `/terminos`.
- [ ] Definir seguro de accidentes para pasajeros (revisar cobertura SPPAT y opciones privadas).

## Fase 1 — Beta cerrada de conductores (semanas 3-6)

**Objetivo:** 10-20 conductores eléctricos verificados en una zona de Quito.

Sin conductores no hay viajes: se arranca por la oferta.

- Buscar dueños de autos eléctricos: grupos de Facebook/WhatsApp de dueños de BYD, Tesla, Kia, etc.,
  concesionarios de eléctricos, flotas pequeñas y conductores de otras apps que ya tengan un eléctrico.
- Propuesta: **comisión del 15 %** (o 0 % el primer mes para los fundadores), soporte directo por WhatsApp.
- Verificación presencial: cédula, licencia, matrícula, revisión del auto. Aprobarlos en Panel → Conductores.
- Usar la lista de espera (`/` → "Quiero conducir") para captar y el botón **Invitar** del panel para enviar el código por WhatsApp.

## Fase 2 — Beta cerrada de pasajeros (semanas 6-12)

**Objetivo:** 200-500 pasajeros invitados, ≥ 70 % de viajes completados.

- Concentrar la demanda en **una zona** con conductores suficientes (ej. La Carolina – González Suárez – Cumbayá)
  y horarios pico, para que los tiempos de espera sean cortos.
- Invitar por oleadas desde la lista de espera; cada usuario tiene un **código de referido** que también sirve de invitación.
- Alianzas: universidades, coworkings y empresas con metas de sostenibilidad (el CO₂ evitado se muestra en cada viaje).
- Revisar cada semana en el panel: tasa de completados, viajes expirados (= faltan conductores), cancelaciones y **feedback**.

## Fase 3 — Beta abierta y Guayaquil/Cuenca (mes 4+)

- Desactivar "exigir invitación" cuando la tasa de viajes expirados sea baja.
- Abrir la segunda ciudad repitiendo el orden: primero conductores, luego pasajeros.

## Qué construir después (prioridad sugerida)

1. **Verificación por SMS/WhatsApp (OTP)** del número de celular en el registro.
2. **Subida de documentos** del conductor (fotos de licencia, matrícula, auto) en lugar de verificarlos por fuera.
3. **Pagos con tarjeta** mediante una pasarela que opere en Ecuador (evaluar Payphone, Kushki, Datafast, Nuvei) y
   pagos con billeteras/QR locales. Luego: liquidación semanal a conductores y facturación electrónica SRI.
4. **Notificaciones push** reales (Web Push / FCM) para avisar ofertas con la app cerrada.
5. **Apps nativas** empaquetando la PWA con Capacitor para publicar en Play Store / App Store (GPS en segundo plano).
6. **Precios dinámicos** suaves en horas pico y tarifas programadas (aeropuerto).
7. **Chat dentro de la app** y número enmascarado entre pasajero y conductor.
8. **Escalabilidad:** pasar SQLite → PostgreSQL y el estado en memoria → Redis (adaptador de Socket.IO) para correr varias instancias.
9. **Mapa de electrolineras propio**, alimentado por los conductores, y recomendación de carga según batería.

## Métricas a vigilar (Panel → Resumen)

| Métrica | Meta beta |
|---|---|
| Tasa de viajes completados | > 70 % |
| Viajes expirados (sin conductor) | < 15 % |
| Calificación promedio de conductores | > 4,7 |
| Pasajeros que repiten en 30 días | > 40 % |
| Conductores activos por semana | crecer cada semana |
