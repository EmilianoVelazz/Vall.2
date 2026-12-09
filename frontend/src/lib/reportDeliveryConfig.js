export const DEFAULT_DELIVERY = Object.freeze({
  enabled: false,
  frequency: 'daily',
  time: '08:00',
  weekday: 1,
  dataQualityPolicy: 'warn',
});

export const DELIVERY_FREQUENCIES = [
  ['twice_daily', 'Con cada corte disponible (06:00 y 14:00)'],
  ['daily', 'Todos los días'],
  ['weekdays', 'De lunes a viernes'],
  ['weekly', 'Una vez por semana'],
];

export const DELIVERY_DAYS = [
  [1, 'Lunes'],
  [2, 'Martes'],
  [3, 'Miércoles'],
  [4, 'Jueves'],
  [5, 'Viernes'],
  [6, 'Sábado'],
  [0, 'Domingo'],
];

export const DELIVERY_HOURS = Array.from({ length: 24 }, (_, hour) => {
  const value = `${String(hour).padStart(2, '0')}:00`;
  return [value, value];
});

export function deliveryDraft(schedule) {
  return {
    ...DEFAULT_DELIVERY,
    ...(schedule?.delivery || {}),
    dataQualityPolicy: schedule?.preferences?.dataQualityPolicy === 'block' ? 'block' : 'warn',
    enabled: Boolean(schedule?.delivery),
  };
}

export function deliveryDescription(delivery) {
  if (!delivery?.enabled) return 'No recibirás envíos automáticos de este informe.';
  if (delivery.frequency === 'twice_daily') {
    return 'Se prepara una edición nueva al terminar cada corte: 06:00 y 14:00.';
  }
  const frequency = DELIVERY_FREQUENCIES.find(([key]) => key === delivery.frequency)?.[1] || 'Todos los días';
  const day = delivery.frequency === 'weekly'
    ? ` · ${DELIVERY_DAYS.find(([key]) => key === Number(delivery.weekday))?.[1] || 'Lunes'}`
    : '';
  return `${frequency}${day} a las ${delivery.time} (hora de Ciudad de México).`;
}
