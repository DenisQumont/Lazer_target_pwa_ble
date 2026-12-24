import {
  SERVICE_UUID,
  CMD,
  MODES,
  FX,
  modeCommand,
  u16Command,
  colorCommand,
  fxMaskCommand,
} from './commands.js';
import { TargetDevice } from './device.js';

const MAX_DEVICES = 5;
const CALIBRATE_WAIT_MS = 1300; // устройство накапливает статистику 1 с (см. README §6)

const devices = new Map(); // id Bluetooth-устройства -> TargetDevice

const devicesEl = document.getElementById('devices');
const emptyEl = document.getElementById('empty');
const logEl = document.getElementById('log');
const connCountEl = document.getElementById('conn-count');
const bcastEl = document.getElementById('bcast');
const bcastCountEl = document.getElementById('bcast-count');
const connectBtn = document.getElementById('btn-connect');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function log(msg) {
  const line = document.createElement('div');
  const t = new Date();
  const ts = [t.getHours(), t.getMinutes(), t.getSeconds()]
    .map((n) => String(n).padStart(2, '0')).join(':');
  line.textContent = `${ts}  ${msg}`;
  logEl.prepend(line);
  while (logEl.children.length > 60) logEl.lastElementChild.remove();
}

function connectedDevices() {
  return [...devices.values()].filter((d) => d.connected);
}

function updateConnCount() {
  const n = connectedDevices().length;
  connCountEl.textContent = `${n}/${MAX_DEVICES}`;
  bcastEl.classList.toggle('hidden', n === 0);
  bcastCountEl.textContent = `(${n})`;
  emptyEl.classList.toggle('hidden', devices.size > 0);
}

async function sendTo(dev, bytes, what) {
  try {
    await dev.send(bytes);
    return true;
  } catch (err) {
    log(`${dev.label}: ошибка «${what}» — ${err.message}`);
    return false;
  }
}

// Одновременная отправка одной команды всем подключённым устройствам.
async function broadcast(bytes, what) {
  const list = connectedDevices();
  if (!list.length) return;
  const results = await Promise.all(list.map((d) => sendTo(d, bytes, what)));
  const ok = results.filter(Boolean).length;
  log(`ВСЕМ: ${what} — доставлено ${ok}/${list.length}`);
}

function modeOptions() {
  return MODES.filter((m) => m.id !== 7) // калибровка — отдельной кнопкой
    .map((m) => `<option value="${m.id}">${m.id} — ${m.name}</option>`)
    .join('');
}

function rgbHex(r, g, b) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// Калибровка одного устройства: [0x07], пауза ≥1.2 с, возврат рабочего режима.
async function calibrate(dev) {
  if (dev.calibrating || !dev.connected) return;
  dev.calibrating = true;
  updateCard(dev);
  const s = dev.state;
  const restore = s && s.mode <= 6 ? s.mode : (s && s.mode === 8 ? 8 : 6);
  log(`${dev.label}: калибровка (лазер не должен светить в матрицу)`);
  await sendTo(dev, modeCommand(CMD.CALIBRATE), 'калибровка');
  await sleep(CALIBRATE_WAIT_MS);
  await sendTo(dev, modeCommand(restore), 'возврат режима');
  dev.calibrating = false;
  updateCard(dev);
}

function renderDevice(dev) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <div class="card-head">
      <div class="card-title">
        <div class="dev-name"></div>
        <div class="dev-serial"></div>
      </div>
      <span class="badge"></span>
      <button class="btn sm btn-toggle" title="Отключить / переподключить"></button>
    </div>
    <div class="stat-row">
      <span>Попаданий: <b class="hit-count">0</b></span>
      <span class="hit-lamp">ожидание</span>
    </div>
    <div class="stat-row small">
      <span>режим: <b class="mode-name">—</b></span>
      <span>порог: <b class="threshold">—</b> мВ</span>
    </div>
    <div class="stat-row small">
      <span>фон: <b class="bg">—</b> мВ</span>
      <span>σ шума: <b class="sigma">—</b> мВ</span>
    </div>
    <div class="swatches">
      <span>цвет ожидания <i class="sw sw1"></i></span>
      <span>цвет попадания <i class="sw sw2"></i></span>
    </div>
    <div class="ctl-row">
      <label>Режим <select class="in-mode">${modeOptions()}</select></label>
    </div>
    <div class="ctl-row">
      <span class="row-label">Эффект сейчас:</span>
      <button class="btn sm" data-fx="${FX.LED}">LED</button>
      <button class="btn sm" data-fx="${FX.PUSH}">PUSH</button>
      <button class="btn sm" data-fx="${FX.FIRE}">FIRE</button>
      <button class="btn sm" data-fx="${FX.ALL}">ВСЁ</button>
    </div>
    <div class="ctl-row">
      <label>соленоид, мс <input class="in-push" type="number" min="0" max="65535"></label>
      <button class="btn sm" data-set="push">→</button>
    </div>
    <div class="ctl-row">
      <label>зажигание, мс <input class="in-fire" type="number" min="0" max="65535"></label>
      <button class="btn sm" data-set="fire">→</button>
    </div>
    <div class="ctl-row">
      <label>порог, мВ <input class="in-thr" type="number" min="0" max="3300"></label>
      <button class="btn sm" data-set="thr">→</button>
    </div>
    <div class="ctl-row">
      <label>цвет ожидания <input class="in-c1" type="color"></label>
      <button class="btn sm" data-set="c1">→</button>
    </div>
    <div class="ctl-row">
      <label>цвет попадания <input class="in-c2" type="color"></label>
      <button class="btn sm" data-set="c2">→</button>
    </div>
    <div class="ctl-row">
      <button class="btn btn-cal">Калибровка</button>
      <button class="btn" data-act="reset">Сброс</button>
      <button class="btn" data-act="zero">0 попаданий</button>
    </div>`;
  devicesEl.appendChild(card);

  const ui = {
    card,
    name: card.querySelector('.dev-name'),
    serial: card.querySelector('.dev-serial'),
    badge: card.querySelector('.badge'),
    toggle: card.querySelector('.btn-toggle'),
    hits: card.querySelector('.hit-count'),
    lamp: card.querySelector('.hit-lamp'),
    modeName: card.querySelector('.mode-name'),
    thr: card.querySelector('.threshold'),
    bg: card.querySelector('.bg'),
    sigma: card.querySelector('.sigma'),
    sw1: card.querySelector('.sw1'),
    sw2: card.querySelector('.sw2'),
    inMode: card.querySelector('.in-mode'),
    inPush: card.querySelector('.in-push'),
    inFire: card.querySelector('.in-fire'),
    inThr: card.querySelector('.in-thr'),
    inC1: card.querySelector('.in-c1'),
    inC2: card.querySelector('.in-c2'),
    btnCal: card.querySelector('.btn-cal'),
  };
  dev.ui = ui;

  ui.name.textContent = dev.device.name || 'TARGET';

  ui.toggle.addEventListener('click', async () => {
    if (dev.connected) {
      dev.disconnect();
    } else {
      try {
        await dev.connect();
      } catch (err) {
        log(`${dev.label}: не удалось переподключиться — ${err.message}`);
      }
      updateCard(dev);
    }
  });

  ui.inMode.addEventListener('change', () => {
    sendTo(dev, modeCommand(Number(ui.inMode.value)), 'режим');
  });

  card.querySelectorAll('[data-fx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendTo(dev, fxMaskCommand(Number(btn.dataset.fx)), 'эффект ' + btn.textContent.trim());
    });
  });

  card.querySelector('[data-set="push"]').addEventListener('click', () => {
    sendTo(dev, u16Command(CMD.SET_PUSH_TIME, ui.inPush.value), 'время соленоида');
  });
  card.querySelector('[data-set="fire"]').addEventListener('click', () => {
    sendTo(dev, u16Command(CMD.SET_FIRE_TIME, ui.inFire.value), 'время зажигания');
  });
  card.querySelector('[data-set="thr"]').addEventListener('click', () => {
    sendTo(dev, u16Command(CMD.SET_THRESHOLD, ui.inThr.value), 'порог');
  });
  card.querySelector('[data-set="c1"]').addEventListener('click', () => {
    sendTo(dev, colorCommand(CMD.SET_COLOUR1, ui.inC1.value), 'цвет ожидания');
  });
  card.querySelector('[data-set="c2"]').addEventListener('click', () => {
    sendTo(dev, colorCommand(CMD.SET_COLOUR2, ui.inC2.value), 'цвет попадания');
  });

  ui.btnCal.addEventListener('click', () => calibrate(dev));
  card.querySelector('[data-act="reset"]').addEventListener('click', () => {
    sendTo(dev, modeCommand(CMD.RESET), 'сброс');
  });
  card.querySelector('[data-act="zero"]').addEventListener('click', () => {
    dev.hits = 0;
    updateCard(dev);
  });

  updateCard(dev);
}

function updateCard(dev) {
  const ui = dev.ui;
  if (!ui) return;
  ui.serial.textContent = dev.serial ? `S/N ${dev.serial}` : '';
  ui.badge.textContent =
    dev.status === 'connected' ? 'онлайн' :
    dev.status === 'connecting' ? 'подключение…' : 'офлайн';
  ui.badge.className = `badge ${dev.status}`;
  ui.toggle.textContent = dev.status === 'connected' ? '×' : '↻';
  ui.card.classList.toggle('offline', dev.status !== 'connected');
  ui.hits.textContent = dev.hits;
  ui.btnCal.disabled = dev.calibrating || !dev.connected;
  ui.btnCal.textContent = dev.calibrating ? 'Калибровка…' : 'Калибровка';

  const s = dev.state;
  if (!s) return;
  const mode = MODES.find((m) => m.id === s.mode);
  ui.modeName.textContent = mode ? mode.name : String(s.mode);
  ui.thr.textContent = s.threshold;
  ui.bg.textContent = s.background;
  ui.sigma.textContent = s.sigma;
  ui.sw1.style.background = rgbHex(s.r1, s.g1, s.b1);
  ui.sw2.style.background = rgbHex(s.r2, s.g2, s.b2);
  const hit = s.hit_active === 1;
  ui.lamp.textContent = hit ? 'ПОПАДАНИЕ' : 'ожидание';
  ui.lamp.classList.toggle('hit', hit);

  // Обновляем поля ввода из состояния, но не трогаем то, что редактирует пользователь.
  const set = (input, value) => {
    if (document.activeElement !== input) input.value = value;
  };
  set(ui.inMode, String(s.mode));
  set(ui.inPush, s.push_Time);
  set(ui.inFire, s.fire_Time);
  set(ui.inThr, s.threshold);
  set(ui.inC1, rgbHex(s.r1, s.g1, s.b1));
  set(ui.inC2, rgbHex(s.r2, s.g2, s.b2));
}

function bindDeviceEvents(dev) {
  dev.addEventListener('state', () => updateCard(dev));
  dev.addEventListener('status', () => {
    updateCard(dev);
    updateConnCount();
    if (dev.status === 'connected') log(`${dev.label}: подключено`);
    if (dev.status === 'disconnected') log(`${dev.label}: отключено`);
  });
}

async function addDevice() {
  if (!navigator.bluetooth) {
    log('Web Bluetooth не поддерживается этим браузером. Нужны Chrome/Edge (Android или desktop) по HTTPS; на iPhone — браузер Bluefy.');
    return;
  }
  if (connectedDevices().length >= MAX_DEVICES) {
    log(`Уже подключено максимум устройств (${MAX_DEVICES}).`);
    return;
  }
  let btDevice;
  try {
    btDevice = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: 'TARGET' }],
      optionalServices: [SERVICE_UUID],
    });
  } catch (err) {
    if (err.name !== 'NotFoundError') log('Ошибка выбора устройства: ' + err.message);
    return;
  }

  const existing = devices.get(btDevice.id);
  if (existing) {
    if (!existing.connected) {
      try {
        await existing.connect();
        updateCard(existing);
      } catch (err) {
        log(`${existing.label}: ${err.message}`);
      }
    } else {
      log('Это устройство уже подключено.');
    }
    return;
  }

  const dev = new TargetDevice(btDevice);
  devices.set(dev.id, dev);
  renderDevice(dev);
  bindDeviceEvents(dev);
  updateConnCount();
  log(`Подключение к ${btDevice.name || 'TARGET'}…`);
  try {
    await dev.connect();
  } catch (err) {
    log(`${dev.label}: ошибка подключения — ${err.message}`);
  }
  updateCard(dev);
  updateConnCount();
}

connectBtn.addEventListener('click', addDevice);

// ---- Панель «всем» ----

document.getElementById('bcast-mode').innerHTML = modeOptions();
document.getElementById('bcast-send-mode').addEventListener('click', () => {
  broadcast(modeCommand(Number(document.getElementById('bcast-mode').value)), 'режим');
});
document.querySelectorAll('[data-bfx]').forEach((btn) => {
  btn.addEventListener('click', () => {
    broadcast(fxMaskCommand(Number(btn.dataset.bfx)), 'эффект ' + btn.textContent.trim());
  });
});
document.querySelector('[data-bparam="push"]').addEventListener('click', () => {
  broadcast(u16Command(CMD.SET_PUSH_TIME, document.getElementById('b-push').value), 'время соленоида');
});
document.querySelector('[data-bparam="fire"]').addEventListener('click', () => {
  broadcast(u16Command(CMD.SET_FIRE_TIME, document.getElementById('b-fire').value), 'время зажигания');
});
document.querySelector('[data-bparam="thr"]').addEventListener('click', () => {
  broadcast(u16Command(CMD.SET_THRESHOLD, document.getElementById('b-thr').value), 'порог');
});
document.querySelector('[data-bparam="c1"]').addEventListener('click', () => {
  broadcast(colorCommand(CMD.SET_COLOUR1, document.getElementById('b-c1').value), 'цвет ожидания');
});
document.querySelector('[data-bparam="c2"]').addEventListener('click', () => {
  broadcast(colorCommand(CMD.SET_COLOUR2, document.getElementById('b-c2').value), 'цвет попадания');
});
document.getElementById('bcast-cal').addEventListener('click', async () => {
  const list = connectedDevices();
  if (!list.length) return;
  log(`ВСЕМ: калибровка (${list.length} устр.)`);
  await Promise.all(list.map((d) => calibrate(d)));
});
document.getElementById('bcast-reset').addEventListener('click', () => {
  broadcast(modeCommand(CMD.RESET), 'сброс');
});
document.getElementById('bcast-zero').addEventListener('click', () => {
  connectedDevices().forEach((d) => { d.hits = 0; updateCard(d); });
  log('Счётчики попаданий обнулены');
});

// ---- PWA: service worker ----

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('SW:', err));
}

updateConnCount();
