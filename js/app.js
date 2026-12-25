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

function modeById(id) {
  return MODES.find((m) => m.id === id) || null;
}

function modeOptions({ includeUnknown = false } = {}) {
  const unknown = includeUnknown
    ? '<option value="" disabled selected>режим неизвестен</option>'
    : '';
  const work = MODES.filter((m) => m.id <= 6)
    .map((m) => `<option value="${m.id}">${m.name}</option>`)
    .join('');
  const calibrate = '<option value="7" disabled>калибровка</option>';
  const off = '<option value="8">выключена</option>';
  return unknown + work + calibrate + off;
}

function rgbHex(r, g, b) {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

function triggerMv(state) {
  return state.background + state.threshold + 3 * state.sigma;
}

function describeTarget(dev) {
  if (dev.status === 'connecting' || dev.status === 'idle') {
    return {
      kind: 'connecting',
      title: 'Подключение',
      detail: 'Открываем Bluetooth и читаем состояние мишени',
      detect: 'нет связи',
    };
  }

  if (dev.status !== 'connected') {
    const mode = dev.state ? modeById(dev.state.mode) : null;
    return {
      kind: 'offline',
      title: 'Нет связи',
      detail: mode
        ? `Последний режим: ${mode.name}. ${mode.hint}`
        : 'Мишень отключена, текущий режим неизвестен',
      detect: 'нет связи',
    };
  }

  if (dev.calibrating || (dev.state && dev.state.mode === 7)) {
    return {
      kind: 'calibrate',
      title: 'Калибровка',
      detail: 'Детект попаданий выключен. Лазер не должен светить в матрицу',
      detect: 'детект выкл',
    };
  }

  if (!dev.state) {
    return {
      kind: 'unknown',
      title: 'Нет данных',
      detail: 'Связь есть, но мишень ещё не прислала своё состояние',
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
      detail: mode ? `Сейчас отрабатывает режим «${mode.name}»` : 'Идёт показ попадания',
      detect: 'детект на паузе',
    };
  }

  return {
    kind: 'armed',
    title: 'Ждёт попадание',
    detail: mode ? mode.hint : `Режим ${dev.state.mode}`,
    detect: 'детект включён',
  };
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
    <div class="status-hero">
      <div class="status-kicker">состояние мишени</div>
      <div class="status-title"></div>
      <div class="status-detail"></div>
      <div class="status-pills">
        <span class="pill-detect"></span>
        <span class="pill-mode"></span>
        <span>попаданий: <b class="hit-count">0</b></span>
      </div>
    </div>
    <div class="metrics">
      <div><span>порог</span><b class="threshold">—</b></div>
      <div><span>фон</span><b class="bg">—</b></div>
      <div><span>шум σ</span><b class="sigma">—</b></div>
      <div><span>сработает от</span><b class="trigger">—</b></div>
    </div>
    <div class="swatches">
      <span>до попадания <i class="sw sw1"></i></span>
      <span>после попадания <i class="sw sw2"></i></span>
    </div>
    <div class="ctl-block">
      <div class="ctl-title">Управление</div>
      <div class="ctl-row">
        <label>Режим <select class="in-mode">${modeOptions({ includeUnknown: true })}</select></label>
      </div>
      <div class="ctl-row">
        <span class="row-label">Эффект сейчас:</span>
        <button class="btn sm" data-fx="${FX.LED}">Лента</button>
        <button class="btn sm" data-fx="${FX.PUSH}">Соленоид</button>
        <button class="btn sm" data-fx="${FX.FIRE}">Зажигание</button>
        <button class="btn sm" data-fx="${FX.ALL}">Всё</button>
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
      </div>
    </div>`;
  devicesEl.appendChild(card);

  const ui = {
    card,
    name: card.querySelector('.dev-name'),
    serial: card.querySelector('.dev-serial'),
    badge: card.querySelector('.badge'),
    toggle: card.querySelector('.btn-toggle'),
    hero: card.querySelector('.status-hero'),
    statusTitle: card.querySelector('.status-title'),
    statusDetail: card.querySelector('.status-detail'),
    detect: card.querySelector('.pill-detect'),
    modePill: card.querySelector('.pill-mode'),
    hits: card.querySelector('.hit-count'),
    thr: card.querySelector('.threshold'),
    bg: card.querySelector('.bg'),
    sigma: card.querySelector('.sigma'),
    trigger: card.querySelector('.trigger'),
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
    if (ui.inMode.value === '') return;
    const mode = Number(ui.inMode.value);
    if (!Number.isInteger(mode) || mode === 7) return;
    sendTo(dev, modeCommand(mode), 'режим');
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
    (dev.status === 'connecting' || dev.status === 'idle') ? 'подключение…' : 'офлайн';
  ui.badge.className = `badge ${dev.status === 'idle' ? 'connecting' : dev.status}`;
  ui.toggle.textContent = dev.status === 'connected' ? '×' : '↻';
  ui.card.classList.toggle('offline', dev.status === 'disconnected');
  ui.hits.textContent = dev.hits;
  ui.btnCal.disabled = dev.calibrating || !dev.connected;
  ui.btnCal.textContent = dev.calibrating ? 'Калибровка…' : 'Калибровка';

  const view = describeTarget(dev);
  ui.hero.className = `status-hero ${view.kind}`;
  ui.statusTitle.textContent = view.title;
  ui.statusDetail.textContent = view.detail;
  ui.detect.textContent = view.detect;

  const s = dev.state;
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
  let announcedState = false;
  dev.addEventListener('state', () => {
    updateCard(dev);
    if (!announcedState && dev.state) {
      announcedState = true;
      const view = describeTarget(dev);
      log(`${dev.label}: ${view.title.toLowerCase()} · ${view.detail}`);
    }
  });
  dev.addEventListener('status', () => {
    if (dev.status === 'connecting') announcedState = false;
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
  const raw = document.getElementById('bcast-mode').value;
  if (raw === '') return;
  const mode = Number(raw);
  if (!Number.isInteger(mode) || mode === 7) return;
  broadcast(modeCommand(mode), 'режим');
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
