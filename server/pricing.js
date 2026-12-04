import { getDb, getNumberSetting } from './db.js';

export const round2 = n => Math.round(n * 100) / 100;

export function getCategories({ includeInactive = false } = {}) {
  const sql = `SELECT * FROM categories ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY sort`;
  return getDb().prepare(sql).all().map(c => ({ ...c, active: !!c.active }));
}

export function getCategory(id) {
  return getDb().prepare('SELECT * FROM categories WHERE id = ? AND active = 1').get(id);
}

export function computeFare(category, distanceKm, durationMin) {
  const raw = category.base_fare + category.per_km * distanceKm + category.per_min * durationMin;
  // Redondeamos a 5 centavos: más fácil para pagos en efectivo.
  const fare = Math.max(category.minimum_fare, Math.round(raw * 20) / 20);
  const rate = getNumberSetting('commission_rate');
  const commission = round2(fare * rate);
  return {
    fare: round2(fare),
    commission,
    driver_earnings: round2(fare - commission),
  };
}

export function co2Saved(distanceKm) {
  return round2(distanceKm * getNumberSetting('co2_kg_per_km'));
}
