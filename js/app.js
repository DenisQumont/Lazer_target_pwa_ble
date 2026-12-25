import {
  SERVICE_UUID,
  CMD,
  MODES,
  modeCommand,
  u16Command,
  colorCommand,
  fxMaskCommand,
} from './commands.js';
import { TargetDevice } from './device.js';

const CALIBRATE_WAIT_MS = 1300;

let device = null;

const emptyEl = document.getElementById('empty');
const panelEl = document.getElementById('panel');
const logEl = document.getElementById('log');
const connectBtn = document.getElementById('btn-connect');
const controlsEl = document.getElementById('controls');

const ui = {
  name: document.getElementById('dev-name'),
  serial: document.getElementById('dev-serial'),
  badge: document.getElementById('badge'),
  hero: document.getElementById('status-hero'),
  statusTitle: document.getElementById('status-title'),
  statusDetail: document.getElementById('status-detail'),
  detect: document.getElementById('pill-detect'),
  modePill: document.getElementById('pill-mode'),
  hits: document.getElementById('hit-count'),
  thr: document.getElementById('threshold'),
  bg: document.getElementById('bg'),
  sigma: document.getElementById('sigma'),
  trigger: document.getElementById('trigger'),
  sw1: document.getElementById('sw1'),
  sw2: document.getElementById('sw2'),
  inMode: document.getElementById('in-mode'),
  inPush: document.getElementById('in-push'),
  inFire: document.getElementById('in-fire'),
  inThr: document.getElementById('in-thr'),
  inC1: document.getElementById('in-c1'),
  inC2: document.getElementById('in-c2'),
  btnCal: document.getElementById('btn-cal'),
};

const dirtyInputs = new Set();

function markDirty(input) {
  dirtyInputs.add(input);
}

function clearDirty(input) {
  dirtyInputs.delete(input);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(msg) {
  const line = document.createElement('div');
  const t = new Date();
  const ts = [t.getHours(), t.getMinutes(), t.getSeconds()]
    .map((n) => String(n).padStart(2, '0')).join(':');
  line.textContent = `${ts}  ${msg}`;
  logEl.prepend(line);
  while (logEl.children.length > 40) logEl.lastElementChild.remove();
}

function modeById(id) {
  return MODES.find((m) => m.id === id) || null;
}

function modeOptions() {
  const unknown = '<option value="" disabled selected>режим неизвестен</option>';
  const work = MODES.filter((m) => m.id <= 6)
    .map((m) => `<option value="${m.id}">${m.name}</option>`)
    .join('');
  return `${unknown}${work}<option value="7" disabled>калибровка</option><option value="8">выключена</option>`;
}

function rgbHex(r, g, b) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function triggerMv(state) {
  return state.background + state.threshold + 3 * state.sigma;
}

function describeTarget(dev) {
  if (!dev || dev.status === 'connecting' || dev.status === 'idle') {
    return {
      kind: 'connecting',
      title: 'Подключение',
      detail: 'Читаем состояние мишени',
      detect: 'нет связи',
    };
  }
  if (dev.status !== 'connected') {
    const mode = dev.state ? modeById(dev.state.mode) : null;
    return {
      kind: 'offline',
      title: 'Нет связи',
      detail: mode ? `Последний режим: ${mode.name}` : 'Мишень отключена',
      detect: 'нет связи',
    };
  }
  if (dev.calibrating || (dev.state && dev.state.mode === 7)) {
    return {
      kind: 'calibrate',
      title: 'Калибровка',
      detail: 'Детект выключен. Лазер не должен светить в матрицу',
      detect: 'детект выкл',
    };
  }
  if (!dev.state) {
    return {
      kind: 'unknown',
      title: 'Нет данных',
      detail: 'Связь есть, ждём состояние. Нажмите «Обновить»',
      detect: 'режим неизвестен',
    };
  }
  const mode = modeById(dev.state.mode);
  if (dev.state.mode === 8) {
    return {
      kind: 'standby',
      title: 'Выключена',
      detail: 'Лента погашена, попадания не считаются',
      detect: 'детект выкл',
    };
  }
  if (dev.state.hit_active === 1) {
    return {
      kind: 'hit',
      title: 'Попадание',
      detail: mode ? mode.hint : 'Идёт показ попадания',
      detect: 'пауза 2 с',
    };
  }
  return {
    kind: 'armed',
    title: 'Ждёт попадание',
    detail: mode ? mode.hint : `Режим ${dev.state.mode}`,
    detect: 'детект включён',
  };
}

function setControlsEnabled(on) {
  controlsEl.querySelectorAll('button, select, input').forEach((el) => {
    if (el.id === 'btn-refresh') {
      el.disabled = !device;
      return;
    }
    el.disabled = !on;
  });
}

async function send(bytes, what) {
  if (!device) return false;
  try {
    await device.send(bytes);
    log(`${what}: отправлено`);
    return true;
  } catch (err) {
    log(`ошибка «${what}»: ${err.message}`);
    return false;
  }
}

async function sendColor(cmd, input, what) {
  try {
    const ok = await send(colorCommand(cmd, input.value), what);
    if (ok) clearDirty(input);
    return ok;
  } catch (err) {
    log(`ошибка «${what}»: ${err.message}`);
    return false;
  }
}

async function calibrate() {
  if (!device || device.calibrating || !device.connected) return;
  device.calibrating = true;
  updateUi();
  const s = device.state;
  const restore = s && s.mode <= 6 ? s.mode : (s && s.mode === 8 ? 8 : 6);
  log('калибровка: лазер не должен светить в матрицу');
  await send(modeCommand(CMD.CALIBRATE), 'калибровка');
  await sleep(CALIBRATE_WAIT_MS);
  await send(modeCommand(restore), 'возврат режима');
  device.calibrating = false;
  updateUi();
}

function updateUi() {
  const hasDevice = Boolean(device);
  emptyEl.classList.toggle('hidden', hasDevice);
  panelEl.classList.toggle('hidden', !hasDevice);

  if (!device) {
    connectBtn.disabled = false;
    connectBtn.textContent = 'Подключить';
    connectBtn.classList.add('primary');
    return;
  }

  ui.name.textContent = device.device.name || 'TARGET';
  ui.serial.textContent = device.serial ? `S/N ${device.serial}` : '';
  ui.badge.textContent =
    device.status === 'connected' ? 'онлайн' :
    (device.status === 'connecting' || device.status === 'idle') ? 'подключение…' : 'офлайн';
  ui.badge.className = `badge ${device.status === 'idle' ? 'connecting' : device.status}`;
  ui.hits.textContent = device.hits;
  ui.btnCal.textContent = device.calibrating ? 'Калибровка…' : 'Калибровка';

  const connecting = device.status === 'connecting' || device.status === 'idle';
  connectBtn.disabled = connecting;
  connectBtn.textContent = connecting ? 'Подключение…' : (device.connected ? 'Отключить' : 'Подключить');
  connectBtn.classList.toggle('primary', !device.connected && !connecting);
  setControlsEnabled(device.connected && !device.calibrating);

  const view = describeTarget(device);
  ui.hero.className = `status-hero ${view.kind}`;
  ui.statusTitle.textContent = view.title;
  ui.statusDetail.textContent = view.detail;
  ui.detect.textContent = view.detect;

  const s = device.state;
  const mode = s ? modeById(s.mode) : null;
  ui.modePill.textContent = mode ? mode.name : '';
  ui.modePill.classList.toggle('hidden', !mode);

  if (!s) {
    ui.thr.textContent = '—';
    ui.bg.textContent = '—';
    ui.sigma.textContent = '—';
    ui.trigger.textContent = '—';
    ui.sw1.style.background = '';
    ui.sw2.style.background = '';
    if (document.activeElement !== ui.inMode) ui.inMode.value = '';
    return;
  }

  ui.thr.textContent = `${s.threshold} мВ`;
  ui.bg.textContent = `${s.background} мВ`;
  ui.sigma.textContent = `${s.sigma} мВ`;
  ui.trigger.textContent = `${triggerMv(s)} мВ`;
  ui.sw1.style.background = rgbHex(s.r1, s.g1, s.b1);
  ui.sw2.style.background = rgbHex(s.r2, s.g2, s.b2);

  const set = (input, value) => {
    // Опрос состояния идёт каждые 0,5 с. Нельзя затирать цвет или число,
    // которые пользователь уже выбрал, но ещё не отправил.
    if (dirtyInputs.has(input) || document.activeElement === input) return;
    input.value = value;
  };
  set(ui.inMode, String(s.mode));
  set(ui.inPush, s.push_Time);
  set(ui.inFire, s.fire_Time);
  set(ui.inThr, s.threshold);
  set(ui.inC1, rgbHex(s.r1, s.g1, s.b1));
  set(ui.inC2, rgbHex(s.r2, s.g2, s.b2));
}

function bindDevice(dev) {
  let announcedState = false;
  dev.addEventListener('state', () => {
    updateUi();
    if (!announcedState && dev.state) {
      announcedState = true;
      const view = describeTarget(dev);
      log(`${view.title.toLowerCase()} · ${view.detail}`);
    }
  });
  dev.addEventListener('status', () => {
    if (dev.status === 'connecting') announcedState = false;
    updateUi();
    if (dev.status === 'connected') {
      log(dev.state ? 'подключено' : 'подключено, состояние ещё не получено');
    }
    if (dev.status === 'disconnected') log('отключено');
  });
}

async function connectSelected(btDevice) {
  if (device && device.id !== btDevice.id) {
    device.disconnect();
  }
  if (!device || device.id !== btDevice.id) {
    device = new TargetDevice(btDevice);
    bindDevice(device);
  }
  updateUi();
  log(`подключение к ${btDevice.name || 'TARGET'}…`);
  try {
    await device.connect();
    if (!device.state) log('мишень не отдала состояние, повторяем чтение');
  } catch (err) {
    log(`ошибка подключения: ${err.message}`);
  }
  updateUi();
}

async function onConnectClick() {
  if (device && device.connected) {
    device.disconnect();
    updateUi();
    return;
  }
  if (device && !device.connected) {
    try {
      await device.connect();
    } catch (err) {
      log(`не удалось переподключиться: ${err.message}`);
    }
    updateUi();
    return;
  }
  if (!navigator.bluetooth) {
    log('Web Bluetooth недоступен. Нужны Chrome/Edge, на iPhone — Bluefy.');
    return;
  }
  try {
    const btDevice = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'TARGET' }],
      optionalServices: [SERVICE_UUID],
    });
    await connectSelected(btDevice);
  } catch (err) {
    if (err.name !== 'NotFoundError') log('ошибка выбора устройства: ' + err.message);
  }
}

ui.inMode.innerHTML = modeOptions();

connectBtn.addEventListener('click', onConnectClick);

ui.inMode.addEventListener('change', () => {
  if (ui.inMode.value === '') return;
  const mode = Number(ui.inMode.value);
  if (!Number.isInteger(mode) || mode === 7) return;
  send(modeCommand(mode), 'режим');
});

document.querySelectorAll('[data-fx]').forEach((btn) => {
  btn.addEventListener('click', () => {
    send(fxMaskCommand(Number(btn.dataset.fx)), btn.textContent.trim());
  });
});

[ui.inPush, ui.inFire, ui.inThr, ui.inC1, ui.inC2].forEach((input) => {
  input.addEventListener('input', () => markDirty(input));
  input.addEventListener('change', () => markDirty(input));
});

document.querySelector('[data-set="push"]').addEventListener('click', async () => {
  if (await send(u16Command(CMD.SET_PUSH_TIME, ui.inPush.value), 'время соленоида')) {
    clearDirty(ui.inPush);
  }
});
document.querySelector('[data-set="fire"]').addEventListener('click', async () => {
  if (await send(u16Command(CMD.SET_FIRE_TIME, ui.inFire.value), 'время зажигания')) {
    clearDirty(ui.inFire);
  }
});
document.querySelector('[data-set="thr"]').addEventListener('click', async () => {
  if (await send(u16Command(CMD.SET_THRESHOLD, ui.inThr.value), 'порог')) {
    clearDirty(ui.inThr);
  }
});
document.querySelector('[data-set="c1"]').addEventListener('click', () => {
  sendColor(CMD.SET_COLOUR1, ui.inC1, 'цвет ожидания');
});
document.querySelector('[data-set="c2"]').addEventListener('click', () => {
  sendColor(CMD.SET_COLOUR2, ui.inC2, 'цвет попадания');
});
ui.inC1.addEventListener('change', () => {
  sendColor(CMD.SET_COLOUR1, ui.inC1, 'цвет ожидания');
});
ui.inC2.addEventListener('change', () => {
  sendColor(CMD.SET_COLOUR2, ui.inC2, 'цвет попадания');
});

ui.btnCal.addEventListener('click', () => calibrate());
document.getElementById('btn-reset').addEventListener('click', () => {
  send(modeCommand(CMD.RESET), 'сброс');
});
document.getElementById('btn-zero').addEventListener('click', () => {
  if (!device) return;
  device.hits = 0;
  updateUi();
});
document.getElementById('btn-refresh').addEventListener('click', async () => {
  if (!device) return;
  if (!device.connected) {
    log('сначала подключите мишень');
    return;
  }
  await device.refreshState();
  if (!device.state) log('состояние так и не пришло');
  updateUi();
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('SW:', err));
}

updateUi();
