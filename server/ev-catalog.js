// Catálogo de vehículos 100% eléctricos aceptados en Zpid.
// La autonomía es aproximada (ciclo WLTP/NEDC de referencia) y solo orienta al conductor;
// el administrador verifica cada vehículo antes de aprobarlo.
// Los híbridos (HEV/PHEV) NO se aceptan: Zpid es 100% eléctrico.

export const DEFAULT_CATEGORIES = [
  {
    id: 'eco', name: 'Zpid Eco', seats: 4,
    description: 'Eléctricos compactos. La opción más económica.',
    base_fare: 0.80, per_km: 0.35, per_min: 0.08, minimum_fare: 2.00,
  },
  {
    id: 'confort', name: 'Zpid Confort', seats: 4,
    description: 'SUV y sedanes eléctricos con más espacio.',
    base_fare: 1.00, per_km: 0.45, per_min: 0.10, minimum_fare: 2.75,
  },
  {
    id: 'premium', name: 'Zpid Premium', seats: 4,
    description: 'Eléctricos de alta gama para ocasiones especiales.',
    base_fare: 1.50, per_km: 0.70, per_min: 0.15, minimum_fare: 4.50,
  },
  {
    id: 'xl', name: 'Zpid XL', seats: 6,
    description: 'SUV eléctricos de 6-7 plazas para grupos.',
    base_fare: 1.50, per_km: 0.65, per_min: 0.14, minimum_fare: 4.00,
  },
];

export const EV_MODELS = [
  { make: 'BYD', model: 'Seagull / Dolphin Mini', category: 'eco', range_km: 300 },
  { make: 'BYD', model: 'Dolphin', category: 'eco', range_km: 400 },
  { make: 'BYD', model: 'Yuan Plus / Atto 3', category: 'confort', range_km: 420 },
  { make: 'BYD', model: 'Yuan Pro', category: 'confort', range_km: 380 },
  { make: 'BYD', model: 'Seal', category: 'premium', range_km: 520 },
  { make: 'BYD', model: 'Han EV', category: 'premium', range_km: 520 },
  { make: 'BYD', model: 'Tang EV', category: 'xl', range_km: 500 },
  { make: 'Tesla', model: 'Model 3', category: 'premium', range_km: 500 },
  { make: 'Tesla', model: 'Model Y', category: 'premium', range_km: 480 },
  { make: 'Kia', model: 'EV6', category: 'premium', range_km: 500 },
  { make: 'Kia', model: 'EV9', category: 'xl', range_km: 500 },
  { make: 'Kia', model: 'Niro EV', category: 'confort', range_km: 450 },
  { make: 'Kia', model: 'Soul EV', category: 'eco', range_km: 400 },
  { make: 'Hyundai', model: 'Kona Electric', category: 'confort', range_km: 450 },
  { make: 'Hyundai', model: 'Ioniq 5', category: 'premium', range_km: 480 },
  { make: 'Hyundai', model: 'Ioniq 6', category: 'premium', range_km: 540 },
  { make: 'Nissan', model: 'Leaf', category: 'eco', range_km: 270 },
  { make: 'Chevrolet', model: 'Bolt EV / EUV', category: 'eco', range_km: 400 },
  { make: 'Renault', model: 'Kwid E-Tech', category: 'eco', range_km: 220 },
  { make: 'Renault', model: 'Megane E-Tech', category: 'confort', range_km: 450 },
  { make: 'JAC', model: 'E-JS1', category: 'eco', range_km: 300 },
  { make: 'JAC', model: 'E-JS4', category: 'confort', range_km: 400 },
  { make: 'GWM', model: 'Ora 03 / Good Cat', category: 'eco', range_km: 400 },
  { make: 'MG', model: 'MG4', category: 'confort', range_km: 435 },
  { make: 'MG', model: 'ZS EV', category: 'confort', range_km: 400 },
  { make: 'Volvo', model: 'EX30', category: 'premium', range_km: 470 },
  { make: 'Volvo', model: 'EX40 / XC40 Recharge', category: 'premium', range_km: 450 },
  { make: 'Chery', model: 'eQ1', category: 'eco', range_km: 300 },
  { make: 'Dongfeng', model: 'Nammi 01 / Box', category: 'eco', range_km: 330 },
  { make: 'Geely', model: 'Geometry C / EX5', category: 'confort', range_km: 450 },
  { make: 'Zeekr', model: '001 / X', category: 'premium', range_km: 500 },
  { make: 'Otro', model: 'Otro modelo 100% eléctrico', category: 'eco', range_km: 300 },
];

export const CATEGORY_RANK = { eco: 0, confort: 1, xl: 1, premium: 2 };

// Un conductor puede atender su categoría y cualquier categoría "inferior"
// (un Premium puede aceptar Eco), excepto XL, que exige 6+ plazas.
export function driverCanServe(driverCategory, rideCategory) {
  if (rideCategory === 'xl') return driverCategory === 'xl';
  if (driverCategory === 'xl') return rideCategory !== 'premium';
  return (CATEGORY_RANK[driverCategory] ?? 0) >= (CATEGORY_RANK[rideCategory] ?? 0);
}
