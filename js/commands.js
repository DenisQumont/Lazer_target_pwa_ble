// BLE UUID-ы и команды мишени TARGET (см. README прошивки).
// u16-параметры передаются little-endian.

export const SERVICE_UUID = '11111111-1111-1111-1111-111111111aaa';
export const CHAR_STATE_UUID = '11111111-1111-1111-1111-111111111bbb'; // notify
export const CHAR_COMMAND_UUID = '11111111-1111-1111-1111-111111111ccc'; // write
export const CHAR_SERIAL_UUID = '11111111-1111-1111-1111-111111111ddd'; // SERIAL_NUMBER_PWA_UUID (read)
// Примечание: серийный номер из DIS (0x2A25) недоступен в Web Bluetooth
// (заблокирован спецификацией), поэтому используется кастомная характеристика.

export const CMD = Object.freeze({
  CALIBRATE: 0x07,
  EXPECTATION: 0x08,
  SET_PUSH_TIME: 0x09,
  SET_FIRE_TIME: 0x0A,
  FX_LED: 0x0B,
  FX_PUSH: 0x0C,
  FX_FIRE: 0x0D,
  FX_ALL: 0x0E,
  RESET: 0x0F,
  SET_THRESHOLD: 0x10,
  SET_BACKGROUND: 0x11,
  SET_COLOUR1: 0x12,
  SET_COLOUR2: 0x13,
  FX_MASK: 0x15,
});

export const MODES = [
  { id: 0, name: 'Лента', hint: 'на попадание лента меняет цвет' },
  { id: 1, name: 'Соленоид', hint: 'на попадание срабатывает соленоид' },
  { id: 2, name: 'Зажигание', hint: 'на попадание срабатывает зажигание' },
  { id: 3, name: 'Соленоид + лента', hint: 'на попадание соленоид и цвет ленты' },
  { id: 4, name: 'Соленоид + зажигание', hint: 'на попадание соленоид и зажигание' },
  { id: 5, name: 'Лента + зажигание', hint: 'на попадание лента и зажигание' },
  { id: 6, name: 'Всё на попадание', hint: 'лента, соленоид и зажигание' },
  { id: 7, name: 'Калибровка', hint: 'детект выключен, плата считает фон и шум' },
  { id: 8, name: 'Выключена', hint: 'лента погашена, попадания не считаются' },
];

// Биты маски для команды FX (0x15) — немедленный эффект.
export const FX = Object.freeze({
  LED: 0x01,
  PUSH: 0x02,
  FIRE: 0x04,
  LED_PUSH: 0x03,
  PUSH_FIRE: 0x06,
  ALL: 0x07,
});

// Одиночный байт-команда (режимы 0x00–0x08, RESET 0x0F, эффекты 0x0B–0x0E).
export function modeCommand(code) {
  return new Uint8Array([code & 0xff]);
}

// Команда с u16 little-endian (SET_PUSH_TIME, SET_FIRE_TIME, SET_THRESHOLD, ...).
export function u16Command(code, value) {
  const v = Math.max(0, Math.min(65535, Math.round(Number(value) || 0)));
  return new Uint8Array([code & 0xff, v & 0xff, (v >> 8) & 0xff]);
}

// Команда с RGB (SET_COLOUR1, SET_COLOUR2). hex — строка вида '#rrggbb'.
export function colorCommand(code, hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex).trim());
  if (!m) throw new Error('неверный цвет: ' + hex);
  return new Uint8Array([code & 0xff, parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]);
}

// Немедленный эффект по маске: бит 0x01 — LED, 0x02 — соленоид, 0x04 — зажигание.
export function fxMaskCommand(mask) {
  return new Uint8Array([CMD.FX_MASK, mask & 0xff]);
}
